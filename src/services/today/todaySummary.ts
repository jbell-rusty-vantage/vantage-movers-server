/**
 * Owner Today › Pulse totals that no existing read gives (Today T1, December 2026). Owner-only, read-only, nothing
 * stored: each section is computed from records that already exist and the whole answer is cached in memory for a
 * minute per server instance.
 *
 * - **Totals with exact-time comparisons.** Leads, bookings, cancellations and successful texts are counted from the
 *   Daily Operations facts (`daily_operations_events`, the same `metric_touches` that build the board's day
 *   document): today so far, and yesterday up to the same New York wall-clock time. The board's hourly buckets would
 *   include all of yesterday's current hour, so they are not used for the comparison.
 * - **Spend.** Lead facts (`services/insights/facts.ts`) priced the Insights way, today so far and yesterday up to the
 *   same minute. Amounts are integer cents.
 * - **Source companies.** Today's eligible leads, spend and unpriced leads per Source Company, plus the official
 *   bookings entered today (Daily Operations booking facts → BookedLead) by the company of their lead. Unattributed
 *   leads are `unknown`; bookings without a lead are `no_lead` or `referral`.
 * - **Bookings per rep.** The same bookings entered today, counted once per rep in the booking's allocations.
 * - **Callbacks due.** Active Desk callback plans whose appointment is before the end of today in New York.
 *
 * Every section fails on its own (`status: "unavailable"`), so one failed read never blanks the others, and a missing
 * comparison is `null`, never 0.
 */
import mongoose from "mongoose";
import { DAILY_OPERATIONS_LIVE_KIND, getDailyOperationsEventModel } from "../../models/DailyOperationsEvent";
import { getDailyOperationsDayModel } from "../../models/DailyOperationsDay";
import { getSalesOutreachFollowupScheduleModel } from "../../models/salesOutreach/followupSchedules";
import { easternDateTimeParts, easternWallClockToUtc, FLORIDA_TIME_ZONE } from "../../utils/easternTime";
import { easternDayKey, easternInstantBounds, nextEasternDayKey, previousEasternDayKey } from "../dailyOperations/dayDocument";
import { companyLabel, loadInsightsCatalog, type InsightsCatalog } from "../insights/catalog";
import { isBillableLeadFact, loadBookingFactsByIds, loadRecentLeadFacts, type BookingFact, type LeadFact } from "../insights/facts";

export const TODAY_SUMMARY_CACHE_MS = 60_000;

const TOTAL_TOUCHES = {
  leads: "leads.total",
  bookings: "bookings.total",
  cancellations: "cancellations.total",
  texts: "messages.successful",
} as const;
type TotalKey = keyof typeof TOTAL_TOUCHES;
const BOOKING_FACT_KINDS = ["booking.created", "booking.employee_pending"] as const;

export type SectionStatus = "ok" | "unavailable";
export type TodayPair = { today: number; yesterday_same_time: number | null };

export type TodaySummary = {
  as_of: string;
  time_zone: typeof FLORIDA_TIME_ZONE;
  day: string;
  /** Yesterday at the same New York wall-clock time: the end of every comparison window. */
  comparison_as_of: string;
  totals: { status: SectionStatus } & Record<TotalKey, TodayPair | null>;
  spend: {
    status: SectionStatus;
    today_cents: number | null;
    yesterday_same_time_cents: number | null;
    /** Eligible leads received today with no price for their feed and day (their spend is not in the total). */
    unpriced_today: number | null;
  };
  sources: { status: SectionStatus; rows: TodaySourceRow[] };
  rep_bookings: { status: SectionStatus; rows: TodayRepBookings[] };
  callbacks_due: { status: SectionStatus; count: number | null };
};

export type TodaySourceRow = {
  /** Source Company slug, or `unknown` (unattributed leads), `no_lead` (leadless bookings) or `referral`. */
  key: string;
  label: string;
  /** Eligible leads received today (no duplicates or bad calls). */
  leads: number;
  /** Official bookings entered today whose lead (or booking source) is this company. */
  booked: number;
  spend_cents: number;
  /** Eligible leads today without a price; a company whose leads are all priced at $0 is free, not unpriced. */
  unpriced: number;
};

export type TodayRepBookings = { agent_id: string; agent_name: string; bookings: number };

// ------------------------------------------------------------------------------------------------ pure composition

/** Yesterday at the same New York wall-clock time. A spring-forward gap falls back to 24 hours earlier. */
export function sameTimeYesterday(now: Date): Date {
  const today = easternDayKey(now);
  const [year, month, day] = previousEasternDayKey(today).split("-").map(Number) as [number, number, number];
  const parts = easternDateTimeParts(now);
  return easternWallClockToUtc(year, month, day, parts.hour, parts.minute, parts.second) ?? new Date(now.getTime() - 86_400_000);
}

export function minuteOfDay(now: Date): number {
  const parts = easternDateTimeParts(now);
  return parts.hour * 60 + parts.minute;
}

const cents = (dollars: number) => Math.round(dollars * 100);
const isUnpriced = (lead: LeadFact) => lead.price.status === "unpriced" || lead.price.status === "no_feed";
/** A lead fact without a minute (an older shape) is placed at the start of its hour. */
const factMinute = (lead: LeadFact) => lead.minute ?? lead.hour * 60;

export function composeSpend(leads: readonly LeadFact[], today: string, nowMinute: number, yesterdayKnown: boolean): TodaySummary["spend"] {
  const yesterday = previousEasternDayKey(today);
  const billable = leads.filter(isBillableLeadFact);
  const todays = billable.filter((lead) => lead.day === today);
  const yesterdays = billable.filter((lead) => lead.day === yesterday && factMinute(lead) < nowMinute);
  const sum = (rows: readonly LeadFact[]) => rows.reduce((total, lead) => total + cents(lead.price.amount), 0);
  return {
    status: "ok",
    today_cents: sum(todays),
    yesterday_same_time_cents: yesterdayKnown ? sum(yesterdays) : null,
    unpriced_today: todays.filter(isUnpriced).length,
  };
}

export function composeSources(catalog: Pick<InsightsCatalog, "companies">, leads: readonly LeadFact[], bookings: readonly BookingFact[], today: string): TodaySourceRow[] {
  const rows = new Map<string, TodaySourceRow>();
  const row = (key: string) => {
    let found = rows.get(key);
    if (!found) {
      found = { key, label: companyLabel(catalog, key), leads: 0, booked: 0, spend_cents: 0, unpriced: 0 };
      rows.set(key, found);
    }
    return found;
  };
  for (const lead of leads) {
    if (lead.day !== today || !isBillableLeadFact(lead)) continue;
    const target = row(lead.company);
    target.leads += 1;
    target.spend_cents += cents(lead.price.amount);
    if (isUnpriced(lead)) target.unpriced += 1;
  }
  for (const booking of bookings) row(booking.company).booked += 1;
  return [...rows.values()].sort((a, b) => b.leads - a.leads || b.booked - a.booked || a.label.localeCompare(b.label));
}

export function composeRepBookings(bookings: readonly BookingFact[]): TodayRepBookings[] {
  const reps = new Map<string, TodayRepBookings>();
  for (const booking of bookings) {
    const seen = new Set<string>();
    for (const allocation of booking.allocations) {
      if (!allocation.agent_id || seen.has(allocation.agent_id)) continue;
      seen.add(allocation.agent_id);
      const rep = reps.get(allocation.agent_id) ?? { agent_id: allocation.agent_id, agent_name: allocation.agent_name, bookings: 0 };
      rep.bookings += 1;
      reps.set(allocation.agent_id, rep);
    }
  }
  return [...reps.values()].sort((a, b) => b.bookings - a.bookings || a.agent_name.localeCompare(b.agent_name));
}

export function composeTotals(today: Record<TotalKey, number>, yesterday: Record<TotalKey, number> | null): TodaySummary["totals"] {
  const pair = (key: TotalKey): TodayPair => ({ today: today[key], yesterday_same_time: yesterday ? yesterday[key] : null });
  return { status: "ok", leads: pair("leads"), bookings: pair("bookings"), cancellations: pair("cancellations"), texts: pair("texts") };
}

// ------------------------------------------------------------------------------------------------ loaders

export type TodaySummaryLoaders = {
  /** Fact counts per total for one New York day, only facts before `before` when given. */
  countTotals(day: string, before: Date | null): Promise<Record<TotalKey, number>>;
  /** Whether Daily Operations has a day document for that day (no document means no history, not zero). */
  hasDay(day: string): Promise<boolean>;
  /** Ids of the official bookings whose Daily Operations booking fact is on that day. */
  bookingIdsOn(day: string): Promise<string[]>;
  catalog(): Promise<InsightsCatalog>;
  recentLeads(catalog: InsightsCatalog, today: string): Promise<LeadFact[]>;
  bookingFacts(catalog: InsightsCatalog, ids: readonly string[]): Promise<BookingFact[]>;
  callbacksDueBefore(end: Date): Promise<number>;
};

const eventModel = () => getDailyOperationsEventModel();

export const mongoTodaySummaryLoaders: TodaySummaryLoaders = {
  async countTotals(day, before) {
    const touches = Object.values(TOTAL_TOUCHES);
    // `{ day, occurred_at }` is the prefix of `{ day: 1, occurred_at: -1, _id: -1 }`; a day holds a few thousand facts.
    const match: Record<string, unknown> = { day, kind: DAILY_OPERATIONS_LIVE_KIND, metric_touches: { $in: touches } };
    if (before) match.occurred_at = { $lt: before };
    const rows = await eventModel().aggregate<{ _id: string; n: number }>([
      { $match: match },
      { $project: { _id: 0, metric_touches: 1 } },
      { $unwind: "$metric_touches" },
      { $match: { metric_touches: { $in: touches } } },
      { $group: { _id: "$metric_touches", n: { $sum: 1 } } },
    ]).option({ maxTimeMS: 8000 });
    const byTouch = new Map(rows.map((row) => [row._id, row.n]));
    return Object.fromEntries((Object.keys(TOTAL_TOUCHES) as TotalKey[]).map((key) => [key, byTouch.get(TOTAL_TOUCHES[key]) ?? 0])) as Record<TotalKey, number>;
  },
  async hasDay(day) {
    return Boolean(await getDailyOperationsDayModel().exists({ day }).maxTimeMS(4000));
  },
  async bookingIdsOn(day) {
    const rows = await eventModel()
      .find({ day, kind: { $in: [...BOOKING_FACT_KINDS] } }, { "links.booking_id": 1, _id: 0 })
      .limit(500)
      .maxTimeMS(4000)
      .lean();
    return [...new Set(rows.map((row) => row.links?.booking_id).filter((id): id is string => typeof id === "string" && mongoose.isValidObjectId(id)))];
  },
  catalog: () => loadInsightsCatalog(),
  recentLeads: (catalog, today) => loadRecentLeadFacts(catalog, today),
  bookingFacts: (catalog, ids) => loadBookingFactsByIds(catalog, ids),
  async callbacksDueBefore(end) {
    // No index leads with kind or appointment_at; the partial unique index holds only active plans (one per subject),
    // so walking it reads active plans only instead of every plan ever made (explain on a scratch copy: IXSCAN).
    return getSalesOutreachFollowupScheduleModel()
      .countDocuments({ status: "active", kind: "callback", appointment_at: { $lt: end } })
      .hint("sod_followup_active_unique")
      .maxTimeMS(4000);
  },
};

async function settle<T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await work() };
  } catch {
    return { ok: false };
  }
}

export async function buildTodaySummary(now: Date, loaders: TodaySummaryLoaders = mongoTodaySummaryLoaders): Promise<TodaySummary> {
  const day = easternDayKey(now);
  const yesterday = previousEasternDayKey(day);
  const comparisonAt = sameTimeYesterday(now);
  const endOfToday = easternInstantBounds(nextEasternDayKey(day)).start;

  const [yesterdayKnown, todayTotals, yesterdayTotals, catalog, bookingIds, callbacks] = await Promise.all([
    settle(() => loaders.hasDay(yesterday)),
    settle(() => loaders.countTotals(day, null)),
    settle(() => loaders.countTotals(yesterday, comparisonAt)),
    settle(() => loaders.catalog()),
    settle(() => loaders.bookingIdsOn(day)),
    settle(() => loaders.callbacksDueBefore(endOfToday)),
  ]);
  const known = yesterdayKnown.ok && yesterdayKnown.value;
  const [leads, bookings] = catalog.ok
    ? await Promise.all([
        settle(() => loaders.recentLeads(catalog.value, day)),
        bookingIds.ok ? settle(() => loaders.bookingFacts(catalog.value, bookingIds.value)) : Promise.resolve({ ok: false as const }),
      ])
    : [{ ok: false as const }, { ok: false as const }];

  const unavailableTotals = { status: "unavailable" as const, leads: null, bookings: null, cancellations: null, texts: null };
  return {
    as_of: now.toISOString(),
    time_zone: FLORIDA_TIME_ZONE,
    day,
    comparison_as_of: comparisonAt.toISOString(),
    totals: todayTotals.ok ? composeTotals(todayTotals.value, known && yesterdayTotals.ok ? yesterdayTotals.value : null) : unavailableTotals,
    spend: leads.ok
      ? composeSpend(leads.value, day, minuteOfDay(now), known)
      : { status: "unavailable", today_cents: null, yesterday_same_time_cents: null, unpriced_today: null },
    sources: catalog.ok && leads.ok && bookings.ok ? { status: "ok", rows: composeSources(catalog.value, leads.value, bookings.value, day) } : { status: "unavailable", rows: [] },
    rep_bookings: bookings.ok ? { status: "ok", rows: composeRepBookings(bookings.value) } : { status: "unavailable", rows: [] },
    callbacks_due: callbacks.ok ? { status: "ok", count: callbacks.value } : { status: "unavailable", count: null },
  };
}

// ------------------------------------------------------------------------------------------------ cache

let cached: { at: number; value: TodaySummary } | null = null;
let inFlight: Promise<TodaySummary> | null = null;

/** One build per instance per minute; concurrent callers share the build in progress. Nothing is written to Mongo. */
export async function getTodaySummary(now: () => Date = () => new Date(), loaders?: TodaySummaryLoaders): Promise<TodaySummary> {
  const started = now();
  if (cached && started.getTime() - cached.at < TODAY_SUMMARY_CACHE_MS && cached.value.day === easternDayKey(started)) return cached.value;
  if (!inFlight) {
    inFlight = buildTodaySummary(started, loaders)
      .then((value) => {
        cached = { at: started.getTime(), value };
        return value;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/** Tests only. */
export function resetTodaySummaryCache(): void {
  cached = null;
  inFlight = null;
}
