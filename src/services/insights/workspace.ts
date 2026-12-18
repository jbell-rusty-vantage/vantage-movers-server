import { z } from "zod";
import { getDailyOperationsEventModel } from "../../models/DailyOperationsEvent";
import { getDailyOperationsDayModel } from "../../models/DailyOperationsDay";
import { easternDateTimeParts, easternWallClockToUtc } from "../../utils/easternTime";
import { easternDayKey } from "../dailyOperations/dayDocument";
import { addDays, dayToUtc, InsightsPeriodError, utcToDay, weekStart } from "./period";
import { companyLabel, loadInsightsCatalog, type InsightsCatalog } from "./catalog";
import { loadPeriodFacts, isBillableLeadFact, type PeriodFacts } from "./facts";
import { round2 } from "./metrics";

export const workspaceQuery = z
  .object({
    unit: z.enum(["day", "week", "month", "year"]).default("day"),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();
type Input = z.infer<typeof workspaceQuery>;
function shift(day: string, unit: Input["unit"], n: number) {
  const d = dayToUtc(day);
  if (unit === "day" || unit === "week") return addDays(day, n * (unit === "week" ? 7 : 1));
  d.setUTCMonth(d.getUTCMonth() + n * (unit === "year" ? 12 : 1), 1);
  return utcToDay(d);
}
function instant(day: string, hour = 0, minute = 0, second = 0) {
  const [y, m, d] = day.split("-").map(Number);
  return easternWallClockToUtc(y, m, d, hour, minute, second) ?? easternWallClockToUtc(y, m, d, hour + 1, 0, 0)!;
}

export function resolveWindow({ unit, date }: Input, now: Date) {
  const today = easternDayKey(now);
  const anchor = date ?? today;
  if (
    !/^20\d{2}-/.test(anchor) ||
    !Number.isFinite(dayToUtc(anchor).getTime()) ||
    utcToDay(dayToUtc(anchor)) !== anchor ||
    anchor > today
  )
    throw new InsightsPeriodError("Choose a valid date through today.");
  const start =
    unit === "day"
      ? anchor
      : unit === "week"
        ? weekStart(anchor)
        : unit === "month"
          ? anchor.slice(0, 7) + "-01"
          : anchor.slice(0, 4) + "-01-01";
  const previous = shift(start, unit, -1);
  const next = shift(start, unit, 1);
  const active = next > today;
  const parts = easternDateTimeParts(now);
  const equivalent =
    unit === "year"
      ? previous.slice(0, 4) + today.slice(4)
      : unit === "month"
        ? previous.slice(0, 7) + today.slice(7)
        : shift(today, unit, -1);
  const clipped = utcToDay(dayToUtc(equivalent)) !== equivalent;
  const compareDay = clipped ? addDays(utcToDay(dayToUtc(equivalent)).slice(0, 7) + "-01", -1) : equivalent;
  const range = (from: string, to: string, cutoff: Date, partial: boolean) => ({
    start: from,
    end_exclusive: to,
    since: instant(from).toISOString(),
    cutoff: cutoff.toISOString(),
    partial,
  });
  return {
    unit,
    previous,
    next: active ? null : next,
    current: range(start, active ? addDays(today, 1) : next, active ? now : instant(next), active),
    prior: range(
      previous,
      active ? addDays(compareDay, 1) : start,
      active ? instant(compareDay, parts.hour, parts.minute, parts.second) : instant(start),
      active,
    ),
  };
}
export type WindowRange = ReturnType<typeof resolveWindow>["current"];
const total = (values: number[]) => round2(values.reduce((a, b) => a + b, 0));
export function summarize(catalog: InsightsCatalog, range: WindowRange, facts: PeriodFacts, unit: Input["unit"] = "day") {
  const end = new Date(range.cutoff);
  const last = addDays(range.end_exclusive, -1);
  const within = (row: { day: string; enteredAt?: Date }) =>
    row.day <= last && (!range.partial || row.day !== last || !row.enteredAt || row.enteredAt < end);
  const leads = facts.leads.filter((l) => !l.arrivedAt || l.arrivedAt < end);
  const cohort = leads.filter(isBillableLeadFact);
  const bookings = facts.bookings.filter(within);
  const cancellations = facts.cancellations.filter(within);
  const booked = (l: (typeof leads)[number]) => {
    const b = l.booked_id && facts.cohortBookings.get(l.booked_id);
    return Boolean(b && within(b) && (!b.enteredAt || b.enteredAt < end) && b.lead_id === l.id);
  };
  const reps = new Map<string, { id: string; name: string; bookings: number; binder: number }>();
  for (const b of bookings) {
    for (const a of b.allocations.length ? b.allocations : [{ agent_id: null, agent_name: "Unknown rep", binder: b.binder }]) {
      const id = a.agent_id ?? "unknown";
      const rep = reps.get(id) ?? { id, name: a.agent_name, bookings: 0, binder: 0 };
      rep.bookings++;
      rep.binder = round2(rep.binder + a.binder);
      reps.set(id, rep);
    }
  }
  const sources = [...new Set([...leads, ...bookings, ...cancellations].map((r) => r.company))].map((slug) => {
    const rows = cohort.filter((l) => l.company === slug);
    return {
      slug,
      id: catalog.companies.get(slug)?.id ?? null,
      name: companyLabel(catalog, slug),
      leads: rows.length,
      converted: rows.filter(booked).length,
      spend: total(rows.map((l) => l.price.amount)),
      unpriced: rows.filter((l) => l.price.status !== "priced").length,
      bookings: bookings.filter((b) => b.company === slug).length,
      cancellations: cancellations.filter((c) => c.company === slug).length,
    };
  });
  const buckets = new Map<string, { day: string; leads: number; bookings: number; cancellations: number; net: number }>();
  function point(label: string) {
    if (!buckets.has(label)) buckets.set(label, { day: label, leads: 0, bookings: 0, cancellations: 0, net: 0 });
    return buckets.get(label)!;
  }
  const hourly = (hour: number) => String(hour).padStart(2, "0") + ":00";
  const label = (day: string) => (unit === "year" ? day.slice(0, 7) : day);
  if (unit === "day") {
    const limit = range.partial ? easternDateTimeParts(end).hour : 23;
    for (let hour = 0; hour <= limit; hour++) point(hourly(hour));
  } else for (let day = range.start; day < range.end_exclusive; day = addDays(day, 1)) point(label(day));
  const eventLabel = (row: { day: string; enteredAt?: Date }) =>
    unit !== "day"
      ? label(row.day)
      : row.enteredAt && easternDayKey(row.enteredAt) === row.day
        ? hourly(easternDateTimeParts(row.enteredAt).hour)
        : "Date only";
  for (const l of leads) point(unit === "day" ? hourly(l.hour) : label(l.day)).leads++;
  for (const b of bookings) point(eventLabel(b)).bookings++;
  for (const c of cancellations) point(eventLabel(c)).cancellations++;
  const series = [...buckets.values()].map((p) => ({ ...p, net: p.bookings - p.cancellations }));
  const converted = cohort.filter(booked).length;
  return {
    range,
    totals: {
      leads: leads.length,
      badCalls: leads.filter((l) => l.bad_call && !l.duplicate).length,
      bookings: bookings.length,
      cancellations: cancellations.length,
      net: bookings.length - cancellations.length,
      binder: total(bookings.map((b) => b.binder)),
      deposits: total(bookings.map((b) => b.deposit)),
      refunds: cancellations.some((c) => c.refundKnown === false) ? null : total(cancellations.map((c) => c.refund)),
      spend: total(cohort.map((l) => l.price.amount)),
      unpriced: cohort.filter((l) => l.price.status !== "priced").length,
      eligible: cohort.length,
      converted,
      conversion: cohort.length ? round2((100 * converted) / cohort.length) : null,
    },
    coverage: catalog.first_lead_day && catalog.first_lead_day <= range.start ? "full" : "limited",
    series,
    reps: [...reps.values()].sort((a, b) => b.binder - a.binder),
    sources: sources.sort((a, b) => b.leads - a.leads),
  };
}

// Completed dates use retained day totals. A partial final date needs intact event evidence
// for the exact cutoff. Never interpret a retired event body as a zero.
async function readTexts(range: WindowRange) {
  const day = { $gte: range.start, $lt: range.end_exclusive };
  const days = await getDailyOperationsDayModel().find({day}, {day:1,messages:1}).maxTimeMS(5000).lean();
  if (days.length !== Math.round((+dayToUtc(range.end_exclusive) - +dayToUtc(range.start)) / 86400000)) return null;
  const last=addDays(range.end_exclusive,-1);
  const out={sent:0,failed:0,skipped:0,deferred:0};
  for(const entry of days){
    const m=entry.messages;
    if(!m || m.unreconstructable_sent_day)return null;
    if(!range.partial||entry.day!==last){
      out.sent+=m.successful;out.failed+=m.failed;out.skipped+=m.skipped;out.deferred+=m.deferred;
      continue;
    }
    const rows=await getDailyOperationsEventModel().aggregate<{_id:string;n:number;before:number}>([
      {$match:{day:last,kind:{$in:["text.sent","text.failed","text.skipped","text.deferred"]}}},
      {$group:{_id:"$kind",n:{$sum:1},before:{$sum:{$cond:[{$lt:["$occurred_at",new Date(range.cutoff)]},1,0]}}}}
    ]).option({maxTimeMS:5000});
    for(const key of ["sent","failed","skipped","deferred"] as const){
      const row=rows.find(r=>r._id==="text."+key);
      if((row?.n??0)!==m[key==="sent"?"successful":key])return null;
      out[key]+=row?.before??0;
    }
  }
  return out;
}

export async function getWorkspaceWindow(query: Input, now = new Date()) {
  const window = resolveWindow(query, now);
  const catalog = await loadInsightsCatalog();
  const read = async (range: WindowRange) => {
    const [facts, texts] = await Promise.all([loadPeriodFacts(catalog, range), readTexts(range).catch(() => null)]);
    return { ...summarize(catalog, range, facts, query.unit), texts };
  };
  const [current, prior] = await Promise.all([read(window.current), read(window.prior)]);
  return { ...window, current, prior, observed: now.toISOString() };
}
