import assert from "node:assert/strict";
import { test } from "node:test";
import type { InsightsCatalog } from "../insights/catalog";
import type { BookingFact, LeadFact } from "../insights/facts";
import {
  buildTodaySummary,
  composeRepBookings,
  composeSources,
  composeSpend,
  countCallbacksDue,
  sameTimeYesterday,
  type TodaySummaryLoaders,
} from "./todaySummary";

const TODAY = "2026-12-17";
const YESTERDAY = "2026-12-16";
// 2:30 PM New York (EST, UTC-5).
const NOW = new Date("2026-12-17T19:30:00.000Z");
const NOW_MINUTE = 14 * 60 + 30;

function lead(over: Partial<LeadFact> & Pick<LeadFact, "day" | "minute">): LeadFact {
  const minute = over.minute ?? 0;
  return {
    id: `lead-${Math.random()}`,
    kind: "form",
    hour: Math.floor(minute / 60),
    duplicate: false,
    billable: true,
    bad_call: false,
    feed: null,
    company: "top10_leads",
    price: { status: "priced", amount: 12.5 },
    receiver_id: null,
    receiver_name: null,
    booked_id: null,
    local: null,
    pickup_state: null,
    delivery_state: null,
    ...over,
  };
}

function booking(id: string, company: string, agents: Array<[string | null, string]>): BookingFact {
  return {
    id, day: TODAY, binder: 1000, deposit: 100, merchant: "M", local: null, referral: company === "referral", leadless: company === "no_lead",
    cancelled: false, allocations: agents.map(([agent_id, agent_name]) => ({ agent_id, agent_name, binder: 500 })),
    lead_id: null, lead_day: null, feed: null, company,
  };
}

const catalog = { companies: new Map([["top10_leads", { slug: "top10_leads", id: null, label: "10Best", active: true }]]) } as unknown as InsightsCatalog;

test("spend, sources and bookings per rep: same-minute cutoff, eligibility, free vs unpriced, buckets, split bookings", () => {
  const leads = [
    lead({ day: TODAY, minute: 600 }),
    lead({ day: TODAY, minute: 610, price: { status: "unpriced", amount: 0 } }),
    lead({ day: TODAY, minute: 620, duplicate: true, billable: false, price: { status: "duplicate", amount: 0 } }),
    lead({ day: TODAY, minute: 630, company: "free_co", price: { status: "priced", amount: 0 } }),
    lead({ day: TODAY, minute: 640, company: "unknown", price: { status: "no_feed", amount: 0 } }),
    lead({ day: YESTERDAY, minute: NOW_MINUTE - 1, price: { status: "priced", amount: 20.11 } }),
    lead({ day: YESTERDAY, minute: NOW_MINUTE, price: { status: "priced", amount: 99 } }),
  ];
  const spend = composeSpend(leads, TODAY, NOW_MINUTE, true);
  assert.deepEqual(spend, { status: "ok", today_cents: 1250, yesterday_same_time_cents: 2011, unpriced_today: 1, unmapped_today: 1 }, "the lead at exactly the same minute yesterday is outside the window; unpriced and unmapped stay apart");
  assert.equal(composeSpend(leads, TODAY, NOW_MINUTE, false).yesterday_same_time_cents, null, "no Daily Operations day yesterday: unavailable, not 0");

  const bookings = [
    booking("b1", "top10_leads", [["rep-a", "Ava"], ["rep-b", "Ben"]]),
    booking("b2", "no_lead", [["rep-a", "Ava"], ["rep-a", "Ava"]]),
    booking("b3", "referral", [[null, "Unknown rep"]]),
  ];
  const rows = composeSources(catalog, leads, bookings, TODAY);
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
  assert.deepEqual(byKey.top10_leads, { key: "top10_leads", label: "10Best", leads: 2, booked: 1, spend_cents: 1250, unpriced: 1, unmapped: 0 });
  assert.deepEqual(byKey.free_co, { key: "free_co", label: "free co", leads: 1, booked: 0, spend_cents: 0, unpriced: 0, unmapped: 0 }, "a $0 price is free, not unpriced");
  assert.equal(byKey.unknown.label, "Unknown source");
  assert.deepEqual([byKey.unknown.unpriced, byKey.unknown.unmapped], [0, 1]);
  assert.deepEqual([byKey.no_lead.booked, byKey.referral.booked], [1, 1], "leadless and referral bookings keep their own rows");

  assert.deepEqual(composeRepBookings(bookings), [
    { agent_id: "rep-a", agent_name: "Ava", bookings: 2 },
    { agent_id: "rep-b", agent_name: "Ben", bookings: 1 },
    { agent_id: "unknown", agent_name: "Unknown rep", bookings: 1 },
  ], "a split booking counts once for each rep; a repeated allocation counts once; a booking with no identified rep is kept as Unknown rep");

  const plans = [
    { plan_id: "p1", subject_id: "s1" },
    { plan_id: "p2", subject_id: "s2" },
    { plan_id: "p3", subject_id: "s3" },
    { plan_id: "p4", subject_id: "s4" },
    { plan_id: "p5", subject_id: "s5" },
    { plan_id: "p6", subject_id: "s6" },
  ];
  const projections = [
    { subject_id: "s1", subject_status: "active", callback: { plan_id: "p1", outcome: "open" } },
    { subject_id: "s2", subject_status: "active", callback: { plan_id: "p2", outcome: "fulfilled" } },
    { subject_id: "s3", subject_status: "closed", callback: { plan_id: "p3", outcome: "overdue" } },
    { subject_id: "s4", subject_status: "review", callback: { plan_id: "p4", outcome: "overdue" } },
    { subject_id: "s5", subject_status: "active", callback: { plan_id: "older-plan", outcome: "open" } },
  ];
  assert.equal(countCallbacksDue(plans, projections), 2, "open and overdue count; fulfilled, closed subjects, another plan's outcome and a subject with no projection do not");
});

test("summary sections: exact-time windows, missing history, and one failed read never blanks the others", async () => {
  const calls: Array<[string, string | null]> = [];
  const loaders = (over: Partial<TodaySummaryLoaders> = {}): TodaySummaryLoaders => ({
    async countTotals(day, before) {
      calls.push([day, before ? before.toISOString() : null]);
      return day === TODAY ? { leads: 10, bookings: 2, cancellations: 0, texts: 40 } : { leads: 8, bookings: 0, cancellations: 1, texts: 30 };
    },
    hasDay: async () => true,
    bookingIdsOn: async () => ["b1"],
    catalog: async () => catalog,
    recentLeads: async () => [lead({ day: TODAY, minute: 600 })],
    bookingFacts: async () => [booking("b1", "top10_leads", [["rep-a", "Ava"]])],
    callbacksDueBetween: async (start, end) => (start.toISOString() === "2026-11-17T05:00:00.000Z" && end.toISOString() === "2026-12-18T05:00:00.000Z" ? 3 : -1),
    ...over,
  });

  const summary = await buildTodaySummary(NOW, loaders());
  assert.equal(summary.comparison_as_of, "2026-12-16T19:30:00.000Z");
  assert.deepEqual(calls.sort(), [[TODAY, null], [YESTERDAY, "2026-12-16T19:30:00.000Z"]].sort());
  assert.deepEqual(summary.totals.bookings, { today: 2, yesterday_same_time: 0 });
  assert.equal(summary.callbacks_due.count, 3, "callbacks from the last 30 days through the end of today in New York");
  assert.deepEqual(summary.rep_bookings.rows, [{ agent_id: "rep-a", agent_name: "Ava", bookings: 1 }]);

  const cases: Array<{ name: string; over: Partial<TodaySummaryLoaders>; check: (s: typeof summary) => void }> = [
    { name: "no day document yesterday", over: { hasDay: async () => false }, check: (s) => {
      assert.equal(s.totals.leads?.yesterday_same_time, null);
      assert.equal(s.spend.yesterday_same_time_cents, null);
    } },
    { name: "totals read fails", over: { countTotals: async () => { throw new Error("x"); } }, check: (s) => {
      assert.equal(s.totals.status, "unavailable");
      assert.equal(s.totals.leads, null);
      assert.equal(s.spend.status, "ok");
    } },
    { name: "booking facts fail", over: { bookingFacts: async () => { throw new Error("x"); } }, check: (s) => {
      assert.equal(s.sources.status, "unavailable");
      assert.equal(s.rep_bookings.status, "unavailable");
      assert.equal(s.spend.status, "ok");
      assert.equal(s.totals.status, "ok");
    } },
    { name: "callbacks read fails", over: { callbacksDueBetween: async () => { throw new Error("x"); } }, check: (s) => {
      assert.deepEqual(s.callbacks_due, { status: "unavailable", count: null });
    } },
  ];
  for (const { name, over, check } of cases) {
    try {
      check(await buildTodaySummary(NOW, loaders(over)));
    } catch (error) {
      throw new Error(`${name}: ${(error as Error).message}`);
    }
  }
});

test("same time yesterday follows the New York wall clock across daylight-saving changes", () => {
  const rows: Array<[string, string]> = [
    ["2026-12-17T19:30:00.000Z", "2026-12-16T19:30:00.000Z"], // 2:30 PM EST, an ordinary day
    ["2026-11-02T19:30:00.000Z", "2026-11-01T19:30:00.000Z"], // the day after fall back: 2:30 PM EST both days
    ["2026-11-01T19:30:00.000Z", "2026-10-31T18:30:00.000Z"], // fall-back day: 2:30 PM EST vs 2:30 PM EDT
    ["2026-03-09T18:30:00.000Z", "2026-03-08T18:30:00.000Z"], // the day after spring forward: 2:30 PM EDT both days
    ["2026-03-09T06:30:00.000Z", "2026-03-08T07:00:00.000Z"], // 2:30 AM EDT; 2:30 AM did not exist yesterday, so 3:00 AM EDT
  ];
  for (const [now, expected] of rows) assert.equal(sameTimeYesterday(new Date(now)).toISOString(), expected, now);
});
