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
 * - **Bookings per rep.** The same bookings entered today, counted once per rep in the booking's allocations; a
 *   booking with no identified rep is counted in an `unknown` row so the rows add up to the total.
 * - **Callbacks due.** Desk callbacks with an appointment in the last 30 days through the end of today whose evaluated outcome
 *   (the Desk projection's `detail.callback`) is still scheduled, open, overdue or pending, on subjects that are not
 *   closed. A stored plan stays `active` after it is fulfilled, so the plan alone would overcount.
 *
 * Every section fails on its own (`status: "unavailable"`), so one failed read never blanks the others, and a missing
 * comparison is `null`, never 0.
 */
import mongoose from "mongoose";
import { getDailyOperationsEventModel } from "../../models/DailyOperationsEvent";
import { getDailyOperationsDayModel } from "../../models/DailyOperationsDay";
import { getSalesOutreachFollowupScheduleModel } from "../../models/salesOutreach/followupSchedules";
import { getSalesOutreachProjectionModel } from "../../models/salesOutreach/projections";
import { easternDateTimeParts, easternWallClockToUtc, FLORIDA_TIME_ZONE } from "../../utils/easternTime";
import { easternDayKey, easternInstantBounds, nextEasternDayKey, previousEasternDayKey } from "../dailyOperations/dayDocument";
import { companyLabel, loadInsightsCatalog, type InsightsCatalog } from "../insights/catalog";
import { isBillableLeadFact, loadBookingFactsByIds, loadRecentLeadFacts, type BookingFact, type LeadFact } from "../insights/facts";

export const TODAY_SUMMARY_CACHE_MS = 60_000;
/** A build with an unavailable section is kept only briefly, so a passing failure clears soon without a rebuild per poll. */
export const TODAY_SUMMARY_FAILED_CACHE_MS = 15_000;
/** Callbacks older than this are not counted as due (a stored plan stays `active` after it is fulfilled). */
export const CALLBACK_LOOKBACK_DAYS = 30;

const TOTAL_TOUCHES = {
  leads: "leads.total",
  bookings: "bookings.total",
  cancellations: "cancellations.total",
  texts: "messages.successful",
} as const;
type TotalKey = keyof typeof TOTAL_TOUCHES;
const BOOKING_FACT_KINDS = ["booking.created", "booking.employee_pending"] as const;
/** The only kinds that touch the four totals (`kinds.ts`); listing them lets the read use `dailyops_day_kind_order`. */
const TOTAL_FACT_KINDS = ["form_lead.created", "call_lead.created", "text.sent", "booking.created", "booking.employee_pending", "cancellation.created"] as const;
/** Outcomes of a callback that still needs a call (`engine/evaluate.ts` `resolveOutcome`). */
const CALLBACK_DUE_OUTCOMES = new Set(["scheduled", "open", "overdue", "pending"]);
/** Upper bounds that keep each read small; past them the section reads unavailable rather than a partial count. */
export const TODAY_SUMMARY_LIMITS = { bookings: 500, callbackPlans: 2000 } as const;
export const UNKNOWN_REP_ID = "unknown";

export type SectionStatus = "ok" | "unavailable";
export type TodayPair = { today: number; yesterday_same_time: number | null };

export type TodaySummary = {
  as_of: string;
  time_zone: typeof FLORIDA_TIME_ZONE;
  day: string;
  /** Yesterday at the same New York wall-clock time: the end of every comparison window. */
  comparison_as_of: string;
  /** When every section below was read (they are built together). */
  observed_at: string;
  totals: { status: SectionStatus } & Record<TotalKey, TodayPair | null>;
  spend: {
    status: SectionStatus;
    today_cents: number | null;
    yesterday_same_time_cents: number | null;
    /** Eligible leads received today whose feed has no price for the day (their spend is not in the total). */
    unpriced_today: number | null;
    /** Eligible leads received today with no mapped feed at all (Insights' `unmapped_leads`). */
    unmapped_today: number | null;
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
  /** Eligible leads today with no mapped feed. */
  unmapped: number;
};

export type TodayRepBookings = { agent_id: string; agent_name: string; bookings: number };

// ------------------------------------------------------------------------------------------------ pure composition

/**
 * Yesterday at the same New York wall-clock time. When that time did not exist (2:xx AM on the day the clocks sprang
 * forward), the comparison ends where the gap ends: 3:00 AM EDT.
 */
export function sameTimeYesterday(now: Date): Date {
  const today = easternDayKey(now);
  const [year, month, day] = previousEasternDayKey(today).split("-").map(Number) as [number, number, number];
  const parts = easternDateTimeParts(now);
  return (
    easternWallClockToUtc(year, month, day, parts.hour, parts.minute, parts.second) ??
    easternWallClockToUtc(year, month, day, parts.hour + 1, 0, 0) ??
    new Date(now.getTime() - 86_400_000)
  );
}

export function minuteOfDay(now: Date): number {
  const parts = easternDateTimeParts(now);
  return parts.hour * 60 + parts.minute;
}

const cents = (dollars: number) => Math.round(dollars * 100);
// The same split as Insights: `unpriced` (a feed without a price) vs `no_feed` (unmapped).
const isUnpriced = (lead: LeadFact) => lead.price.status === "unpriced";
const isUnmapped = (lead: LeadFact) => lead.price.status === "no_feed";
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
    unmapped_today: todays.filter(isUnmapped).length,
  };
}

export function composeSources(catalog: Pick<InsightsCatalog, "companies">, leads: readonly LeadFact[], bookings: readonly BookingFact[], today: string): TodaySourceRow[] {
  const rows = new Map<string, TodaySourceRow>();
  const row = (key: string) => {
    let found = rows.get(key);
    if (!found) {
      found = { key, label: companyLabel(catalog, key), leads: 0, booked: 0, spend_cents: 0, unpriced: 0, unmapped: 0 };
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
    if (isUnmapped(lead)) target.unmapped += 1;
  }
  for (const booking of bookings) row(booking.company).booked += 1;
  return [...rows.values()].sort((a, b) => b.leads - a.leads || b.booked - a.booked || a.label.localeCompare(b.label));
}

export function composeRepBookings(bookings: readonly BookingFact[]): TodayRepBookings[] {
  const reps = new Map<string, TodayRepBookings>();
  for (const booking of bookings) {
    const seen = new Set<string>();
    if (!booking.allocations.some((allocation) => allocation.agent_id)) {
      const unknown = reps.get(UNKNOWN_REP_ID) ?? { agent_id: UNKNOWN_REP_ID, agent_name: "Unknown rep", bookings: 0 };
      unknown.bookings += 1;
      reps.set(UNKNOWN_REP_ID, unknown);
      continue;
    }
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

/** Callbacks that still need a call: the plan's own evaluated outcome on a subject that is not closed. */
export function countCallbacksDue(
  plans: ReadonlyArray<{ plan_id: string; subject_id: string }>,
  projections: ReadonlyArray<{ subject_id: string; subject_status: string | null; callback: { plan_id?: unknown; outcome?: unknown } | null }>,
): number {
  const bySubject = new Map(projections.map((row) => [row.subject_id, row]));
  return plans.filter((plan) => {
    const projection = bySubject.get(plan.subject_id);
    if (!projection || projection.subject_status === "closed" || !projection.callback) return false;
    return projection.callback.plan_id === plan.plan_id && CALLBACK_DUE_OUTCOMES.has(String(projection.callback.outcome));
  }).length;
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
  /** Callbacks still needing a call with an appointment in `[start, end)`. */
  callbacksDueBetween(start: Date, end: Date): Promise<number>;
};

const eventModel = () => getDailyOperationsEventModel();

export const mongoTodaySummaryLoaders: TodaySummaryLoaders = {
  async countTotals(day, before) {
    const touches = Object.values(TOTAL_TOUCHES);
    // `{ day, kind, occurred_at }` is the prefix of `dailyops_day_kind_order`; only the six counted kinds are fetched.
    const match: Record<string, unknown> = { day, kind: { $in: [...TOTAL_FACT_KINDS] }, metric_touches: { $in: touches } };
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
      .limit(TODAY_SUMMARY_LIMITS.bookings + 1)
      .maxTimeMS(4000)
      .lean();
    if (rows.length > TODAY_SUMMARY_LIMITS.bookings) throw new Error("Too many booking facts today for the summary");
    return [...new Set(rows.map((row) => row.links?.booking_id).filter((id): id is string => typeof id === "string" && mongoose.isValidObjectId(id)))];
  },
  catalog: () => loadInsightsCatalog(),
  recentLeads: (catalog, today) => loadRecentLeadFacts(catalog, today),
  bookingFacts: (catalog, ids) => loadBookingFactsByIds(catalog, ids),
  async callbacksDueBetween(start, end) {
    // Active plans only (one per subject at most), walked through the partial unique index that holds exactly them.
    const plans = await getSalesOutreachFollowupScheduleModel()
      .find({ status: "active", kind: "callback", appointment_at: { $gte: start, $lt: end } }, { _id: 1, subject_id: 1 })
      .hint("sod_followup_active_unique")
      .limit(TODAY_SUMMARY_LIMITS.callbackPlans + 1)
      .maxTimeMS(4000)
      .lean();
    if (plans.length > TODAY_SUMMARY_LIMITS.callbackPlans) throw new Error("Too many callback plans for the summary");
    if (!plans.length) return 0;
    const projections = await getSalesOutreachProjectionModel()
      .find({ subject_id: { $in: plans.map((plan) => plan.subject_id) } }, { subject_id: 1, subject_status: 1, "detail.callback": 1 })
      .maxTimeMS(4000)
      .lean();
    return countCallbacksDue(
      plans.map((plan) => ({ plan_id: String(plan._id), subject_id: String(plan.subject_id) })),
      (projections as Array<{ subject_id: unknown; subject_status?: string | null; detail?: { callback?: { plan_id?: unknown; outcome?: unknown } | null } | null }>).map((row) => ({
        subject_id: String(row.subject_id),
        subject_status: row.subject_status ?? null,
        callback: row.detail?.callback ?? null,
      })),
    );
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
    settle(() => loaders.callbacksDueBetween(new Date(endOfToday.getTime() - (CALLBACK_LOOKBACK_DAYS + 1) * 86_400_000), endOfToday)),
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
    observed_at: now.toISOString(),
    totals: todayTotals.ok ? composeTotals(todayTotals.value, known && yesterdayTotals.ok ? yesterdayTotals.value : null) : unavailableTotals,
    spend: leads.ok
      ? composeSpend(leads.value, day, minuteOfDay(now), known)
      : { status: "unavailable", today_cents: null, yesterday_same_time_cents: null, unpriced_today: null, unmapped_today: null },
    sources: catalog.ok && leads.ok && bookings.ok ? { status: "ok", rows: composeSources(catalog.value, leads.value, bookings.value, day) } : { status: "unavailable", rows: [] },
    rep_bookings: bookings.ok ? { status: "ok", rows: composeRepBookings(bookings.value) } : { status: "unavailable", rows: [] },
    callbacks_due: callbacks.ok ? { status: "ok", count: callbacks.value } : { status: "unavailable", count: null },
  };
}

// ------------------------------------------------------------------------------------------------ cache

let cached: { at: number; ttl: number; value: TodaySummary } | null = null;
let inFlight: { day: string; promise: Promise<TodaySummary> } | null = null;

const anyUnavailable = (summary: TodaySummary) =>
  [summary.totals, summary.spend, summary.sources, summary.rep_bookings, summary.callbacks_due].some((section) => section.status !== "ok");

/**
 * One build per instance per minute; concurrent callers for the same New York day share the build in progress. A
 * build with an unavailable section is kept for 15 seconds only, so it is retried soon. Nothing is written.
 */
export async function getTodaySummary(now: () => Date = () => new Date(), loaders?: TodaySummaryLoaders): Promise<TodaySummary> {
  const started = now();
  const day = easternDayKey(started);
  if (cached && started.getTime() - cached.at < cached.ttl && cached.value.day === day) return cached.value;
  if (!inFlight || inFlight.day !== day) {
    const build = buildTodaySummary(started, loaders)
      .then((value) => {
        // A build that finished after midnight for the previous day must not replace the new day's answer.
        if (!cached || cached.value.day <= value.day) {
          cached = { at: started.getTime(), ttl: anyUnavailable(value) ? TODAY_SUMMARY_FAILED_CACHE_MS : TODAY_SUMMARY_CACHE_MS, value };
        }
        return value;
      })
      .finally(() => {
        if (inFlight?.promise === build) inFlight = null;
      });
    inFlight = { day, promise: build };
  }
  return inFlight.promise;
}

/** Tests only. */
export function resetTodaySummaryCache(): void {
  cached = null;
  inFlight = null;
}
