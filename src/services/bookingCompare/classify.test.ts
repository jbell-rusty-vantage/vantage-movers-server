import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyBookingCompare,
  type CompareResult,
  type GranotJob,
  type OwnerBookedRow,
  type OwnerWorkbookRows,
  type VantageBooking,
} from "./classify";

// Synthetic people; each case mirrors a conflict found in the Dec 20–21 cross-checks.
let nextRow = 100;
const own = (job: string, o: Partial<OwnerBookedRow> = {}): OwnerBookedRow => ({
  row: ++nextRow, job, book_date: "2026-09-10", agent: "Ann", customer: "Pat Doe",
  deposit: 500, binder: 500, source: "Top10 Inbounds", ...o,
});
const book = (job: string, o: Partial<VantageBooking> = {}): VantageBooking => ({
  id: `b-${job}`, job_no: job, book_date: "2026-09-10", customer: "Pat Doe",
  deposit: 500, binder: 500, agents: ["Ann"], source: "Top10 Inbounds", ...o,
});
const refund = (job: string, amount: number, status = "Refunded") => ({ row: ++nextRow, job, date: "2026-09-20", customer: "Pat Doe", amount, status });

/** `status/matched_by|kind:detail@other_job,…` per result key. */
const summary = (results: CompareResult[]) =>
  Object.fromEntries(results.map((r) => [
    r.key,
    `${r.status}/${r.matched_by}|${r.flags.map((f) => `${f.kind}:${f.detail}${f.other_job ? `@${f.other_job}` : ""}`).sort().join(",")}`,
  ]));

const cases: Array<{
  name: string;
  owner: Partial<OwnerWorkbookRows>;
  vantage?: VantageBooking[];
  granot?: GranotJob[];
  expected: Record<string, string>;
}> = [
  {
    name: "a P-prefixed Owner job matches the bare booking job; a repeated number is one job",
    owner: { booked: [own("P5561881"), own("P5550001 P5550001"), own("5550003 5550003")] },
    vantage: [book("5561881"), book("5550001", { id: "b2" }), book("5550003", { id: "b3" })],
    expected: { "5561881": "exact/job|", "5550001": "exact/job|", "5550003": "exact/job|" },
  },
  {
    name: "a booking's job alias matches",
    owner: { booked: [own("1000002")] },
    vantage: [book("P1000001", { job_aliases: ["P1000002"] })],
    expected: { "1000002": "exact/alias|" },
  },
  {
    name: "money kinds",
    owner: {
      booked: [
        own("5000001"),
        own("5000002", { book_date: "2026-06-01" }), own("5000002", { book_date: "2026-06-20", deposit: 300, binder: 0 }),
        own("5000003", { book_date: "2026-06-01" }), own("5000003", { book_date: "2026-06-20", deposit: 300, binder: 0 }),
        own("5000004", { deposit: 5195, binder: 4438.99, customer: "Jill Spree" }),
        own("5000006", { deposit: 1000, binder: 1000 }),
        own("5000007", { deposit: 900, binder: 3000 }),
        own("5000008", { deposit: 400, binder: 400 }), own("5000008", { agent: "Bob", deposit: 600, binder: 600 }),
        own("5000009"), own("5000009", { binder: 400 }), own("5000009"),
      ],
    },
    vantage: [
      book("5000001", { deposit: 500.4 }),
      book("5000002", { book_date: "2026-06-01" }),
      book("5000003", { book_date: "2026-06-01", total_paid: 800 }),
      book("5000004", { deposit: 10390, binder: 4438.99, customer: "Jill Spree" }),
      book("5000006", { deposit: 500, binder: 1000 }),
      book("5000007", { deposit: 3000, binder: 900 }),
      book("5000008", { deposit: 400, binder: 1000, agents: ["Ann", "Bob"] }),
      book("5000009"),
    ],
    expected: {
      "5000001": "money/job|money:cents",
      "5000002": "money/job|money:extra_payment",
      "5000003": "exact/job|",
      "5000004": "money/job|money:double",
      "5000006": "money/job|money:half",
      "5000007": "money/job|money:swapped",
      "5000008": "money/job|money:split",
      "5000009": "exact/job|",
    },
  },
  {
    name: "the same sale on another job, a booking with no job number, and a job held by another sale",
    owner: {
      booked: [
        own("5559856", { customer: "Kara Gold" }),
        own("5561462", { customer: "Jon Fisk" }),
        own("P5560873", { customer: "Lena Frost", book_date: "2026-07-26", deposit: 883.75, binder: 883.75 }),
        own("P5559342", { customer: "Ron Ellis", book_date: "2026-07-28", deposit: 5174.8, binder: 5174.8, agent: "Roy" }),
      ],
    },
    vantage: [
      book("P5559853", { customer: "Kara Gold" }),
      book("Jon Fisk", { id: "name-in-job", customer: "Jon Fisk" }),
      book("P5559342", { customer: "Lena Frost", book_date: "2026-07-26", deposit: 883.75, binder: 883.75 }),
    ],
    expected: {
      "5559856": "same_sale_other_job/same_sale|same_sale_other_job:vantage_on_other_job@P5559853",
      "5561462": "same_sale_other_job/same_sale|same_sale_other_job:vantage_job_missing@Jon Fisk",
      "5560873": "same_sale_other_job/same_sale|same_sale_other_job:vantage_on_job_held_by_other_sale@P5559342",
      "5559342": "same_sale_other_job/null|owner_only:gap,same_sale_other_job:job_holds_other_sale@P5560873",
    },
  },
  {
    name: "Owner-only (gap before Sep 1, missing after) and the same customer booked on another job",
    owner: {
      booked: [
        own("5000010", { book_date: "2026-06-01", customer: "Max Rowe" }),
        own("5000011", { book_date: "2026-09-15", customer: "Ida Penn" }),
        own("5000012", { book_date: "2026-09-05", customer: "Jill Spree", deposit: 5195 }),
      ],
    },
    vantage: [book("5000013", { book_date: "2026-09-12", customer: "Jill Spree", deposit: 10390 })],
    expected: {
      "5000010": "owner_only/null|owner_only:gap",
      "5000011": "owner_only/null|owner_only:missing",
      "5000012": "same_sale_other_job/null|owner_only:missing,same_sale_other_job:same_customer_other_job@5000013",
      "5000013": "vantage_only/null|vantage_only:nowhere_on_owner_sheet",
    },
  },
  {
    name: "an Auto sale held as a booking",
    owner: { booked: [], auto: [{ row: 7, job: "5564421", book_date: "2026-09-10", agent: "Ann", customer: "Dan Moss", deposit: 400 }] },
    vantage: [book("AT5564421", { customer: "Dan Moss" })],
    expected: { "5564421": "vantage_only/null|auto_sale:auto_deal_held_as_booking,vantage_only:on_auto_deals" },
  },
  {
    name: "source expects Granot; an Owner-only label difference is info",
    owner: {
      booked: [
        own("5000020", { customer: "Al One" }),
        own("5000021", { customer: "Bo Two", source: "Referral" }),
        own("5000022", { customer: "Cy Three", source: "Referral" }),
      ],
    },
    vantage: [
      book("5000020", { customer: "Al One" }),
      book("5000021", { customer: "Bo Two", source: "10best Inbounds" }),
      book("5000022", { customer: "Cy Three" }),
    ],
    granot: [
      { job_no: "5000020", status: "Booked", source: "10best Inbounds" },
      { job_no: "5000021", status: "Booked", source: "10best Inbounds" },
    ],
    expected: {
      "5000020": "source/job|source:vantage_differs_from_granot",
      "5000021": "source/job|source:owner_sheet_differs",
      "5000022": "source/job|source:owner_differs_no_granot",
    },
  },
  {
    name: "refunds: partial (Owner question), QA refunds with and without a booking, and a refund with no cancellation",
    owner: {
      booked: [
        own("5554856", { book_date: "2026-05-10", deposit: 3413.28, binder: 3413.28, customer: "Gus Hale" }),
        own("5000030", { customer: "Flo Neat" }),
        own("5557464", { customer: "Ula Vance", deposit: 3250.57, binder: 3250.57 }),
      ],
      qa: [
        { row: 9, job: "5558016", date: "2026-06-01", agent: "Ann", customer: "Hal Quinn", amount: 200 },
        { row: 10, job: "5557464", date: "2026-09-12", agent: "Ann", customer: "Ula Vance", amount: 3313 },
        { row: 11, job: "5558017", date: "2026-06-01", agent: "Ann", customer: "Ivy Rook", amount: 200 },
      ],
      refunds: [refund("5558017", 1000), refund("5558018", 700, "no refund"), refund("5554856", 1108), refund("5558016", 200), refund("5000030", 500), refund("5557464", 3313)],
    },
    vantage: [
      book("5000030", { customer: "Flo Neat" }),
      book("5557464", { customer: "Ula Vance", deposit: 3250.57, binder: 3250.57 }),
    ],
    expected: {
      "5554856": "owner_only/null|owner_only:gap,refund:partial",
      "5558016": "refund/null|refund:qa_refund",
      "5558017": "refund/null|refund:refund_without_sale",
      "5000030": "refund/job|refund:no_cancellation",
      "5557464": "refund/job|refund:qa_refund",
    },
  },
  {
    name: "a sale before the window refunded inside it is reported only when Vantage holds the booking",
    owner: {
      booked: ["5000070", "5000071", "5000072"].map((job) => own(job, { book_date: "2026-04-01" })),
      refunds: ["5000070", "5000071", "5000072"].map((job) => refund(job, 500)),
    },
    vantage: [
      book("5000070", { book_date: "2026-04-01" }),
      book("5000071", { book_date: "2026-04-01", cancellation: { date: "2026-09-20", refund_amount: 500 } }),
    ],
    expected: { "5000070": "refund/job|refund:no_cancellation" },
  },
  {
    name: "agent, book date and name; Granot cancelled; Granot only",
    owner: { booked: [own("5000050"), own("5000051", { customer: "Ed Moor" }), own("5000060", { customer: "Vi Lane" }), own("5000062", { customer: "Oz Park" })] },
    vantage: [
      book("5000050", { agents: ["Bob"], book_date: "2026-09-20", customer: "Sam Lee" }),
      book("5000051", { book_date: "2026-09-12", customer: "Ed Moor" }),
      book("5000060", { customer: "Vi Lane" }),
      book("5000062", { customer: "Oz Park", job_aliases: ["5000063"] }),
    ],
    granot: [
      { job_no: "5000060", status: "Cancelled", source: "Top10 Inbounds" },
      { job_no: "P5000061", status: "Booked", book_date: "2026-09-12" },
      { job_no: "5000062", status: "Releas" }, // Granot truncates it
      { job_no: "P5000063", status: "Booked", book_date: "2026-09-12" }, // an alias, so Vantage holds it
    ],
    expected: {
      "5000050": "agent/job|agent:primary_differs,book_date:over_3_days,customer_name:no_shared_word",
      "5000051": "book_date/job|book_date:1_to_3_days",
      "5000060": "granot_status/job|granot_status:cancelled",
      "5000061": "granot_only/null|granot_only:booked_in_granot",
      "5000062": "granot_status/job|granot_status:releas",
    },
  },
  {
    name: "Owner data issues: a name in the job cell, two job numbers, an outlier amount",
    owner: {
      booked: [
        own("Jon Fish", { row: 900 }),
        own("P5550001 P5550002", { row: 901 }),
        own("5000040"), own("5000040", { row: 902, deposit: 300000 }),
        own("5000041", { row: 903, deposit: 300000 }), own("5000042", { row: 904, binder: 60000 }),
      ],
    },
    vantage: [book("5000040"), book("5000041")],
    expected: {
      "owner-row:900": "owner_data_issue/null|owner_data_issue:no_job_number",
      "owner-row:901": "owner_data_issue/null|owner_data_issue:two_job_numbers",
      "5000040": "owner_data_issue/job|owner_data_issue:outlier_amount_row_902",
      "5000041": "owner_data_issue/job|owner_data_issue:outlier_amount_row_903",
      "5000042": "owner_data_issue/null|owner_data_issue:outlier_amount_row_904",
    },
  },
];

test("classifyBookingCompare labels each job across the Owner sheet, Vantage and Granot", () => {
  for (const c of cases) {
    const results = classifyBookingCompare(
      { owner: { booked: [], ...c.owner }, vantage: c.vantage ?? [], granot: c.granot },
      { from: "2026-04-30", currentFrom: "2026-09-01" },
    );
    assert.deepEqual(summary(results), c.expected, c.name);
  }
});
