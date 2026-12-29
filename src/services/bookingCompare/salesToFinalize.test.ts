import assert from "node:assert/strict";
import { test } from "node:test";
import type { FoundLead } from "../bookings/bookingLeadLookup";
import type { OwnerBookedRow } from "./classify";
import { readSalesToFinalize, type SaleInputs } from "./salesToFinalize";

const DAY = "2026-12-28";
const sale = (row: number, job: string, over: Partial<OwnerBookedRow> = {}): OwnerBookedRow => ({
  row, job, book_date: DAY, agent: "Rep One", customer: `Customer ${String.fromCharCode(65 + row).repeat(4)}`, deposit: 500, binder: 500,
  source: "10best Inbounds", refunded: "", merchant: "Elavon CC", lid: "", ...over,
});
const booking = (id: string, job_no: string, customer_name: string, over = {}) => ({
  _id: id, job_no, customer_name, book_date: new Date(`${DAY}T00:00:00Z`), deposit_amount: 500, total_binder_amount: 500, source: "10best Inbounds",
  agent_allocations: [{ agent: "a1", agent_name_snapshot: "Rep One" }], ...over,
});
const person = (name: string, active = true, name_aliases: string[] = []) => ({ name, normalized_name: name.toLowerCase(), active, name_aliases });

function inputs(booked: OwnerBookedRow[], over: { bookings?: unknown[]; auto?: string[]; refunds?: string[]; issues?: SaleInputs["workbook"]["issues"] } = {}): SaleInputs {
  return {
    workbook: {
      rows: {
        booked, qa: [],
        auto: (over.auto ?? []).map((job, row) => ({ row, job, book_date: DAY, agent: "", customer: "", deposit: 1 })),
        refunds: (over.refunds ?? []).map((job, row) => ({ row, job, date: DAY, customer: "", amount: 500, status: "refunded" })),
      },
      rows_per_tab: { booked: booked.length, qa: 0, auto: 0, refunds: 0 }, issues: over.issues ?? [],
    },
    records: {
      bookings: (over.bookings ?? []) as SaleInputs["records"]["bookings"], cancellations: [], customers: [], leads: [],
      agents: [{ _id: "a1", name: "Rep One", normalized_name: "rep one" }],
      granularities: [{ _id: "g1", granularity_key: "10best_inbounds", crm_label: "10best Inbounds", owner_label: "10best" }],
      labelMappings: [], links: [], bookingCases: [], openReleaseJobs: [],
    },
    agents: [person("Rep One", true, ["rep uno"]), person("Rep Two"), person("Rep Gone", false)],
    merchants: [person("Elavon"), person("Seamless"), person("Old Pay", false)],
  };
}
const read = async (data: SaleInputs, findLeads: (lookup: { leadId?: string; jobNo?: string | null }) => Promise<FoundLead[]> = async () => [], to = DAY) => {
  const outcome = await readSalesToFinalize({} as never, { from: DAY, to }, {
    state: { switches: async () => ({ run: true, conflicts: true }) }, sheetId: () => "sheet", load: async () => data, findLeads,
  });
  assert.equal(outcome.status, "ok");
  return (outcome as Extract<typeof outcome, { status: "ok" }>).data;
};

test("each sale is ready, has a question, or must not be filed, and every sale of the day is counted once", async () => {
  const other = "Pat Jones";
  const cases: Array<[string, OwnerBookedRow[], "ready" | "needs_answer" | "do_not_file", string[], Parameters<typeof inputs>[1]?]> = [
    ["complete", [sale(2, "P5550001")], "ready", []],
    ["agent alias, merchant label and an unknown source", [sale(2, "P5550001", { agent: "Rep Uno", merchant: "seamless", source: "Somewhere" })], "ready", []],
    ["a correction replaces the first row", [sale(2, "P5550001", { merchant: "Zelle", binder: 1 }), sale(3, "P5550001", { customer: "Customer CCCC" })], "ready", []],
    ["no merchant", [sale(2, "P5550001", { merchant: "" })], "needs_answer", ["no_merchant"]],
    ["merchant not in the catalog", [sale(2, "P5550001", { merchant: "Zelle" })], "needs_answer", ["merchant_unknown"]],
    ["former agent, retired merchant", [sale(2, "P5550001", { agent: "Rep Gone", merchant: "Old Pay" })], "needs_answer", ["agent_inactive", "merchant_inactive"]],
    ["blank customer and unreadable amounts", [sale(2, "P5550001", { customer: "", deposit: 0, binder: 0 })], "needs_answer", ["no_customer", "no_deposit", "no_binder"]],
    ["a split whose second amount can't be read", [sale(2, "P5550001"), sale(3, "P5550001", { agent: "Rep Two", deposit: 0 })], "needs_answer", ["no_deposit"],
      { issues: [{ tab: "Booked Deals", row: 3, column: "Deposit Amount", reason: "unreadable_amount" }] }],
    ["a split with one agent missing", [sale(2, "P5550001"), sale(3, "P5550001", { agent: "" })], "needs_answer", ["no_agent"]],
    ["no job number", [sale(2, "call back")], "needs_answer", ["no_job_number"]],
    ["two payments", [sale(2, "P5550001"), sale(3, "P5550001", { deposit: 200 })], "needs_answer", ["several_payments"]],
    ["one agent spelled two ways", [sale(2, "P5550001"), sale(3, "P5550001", { agent: "Rep Uno" })], "needs_answer", ["same_agent_twice"]],
    ["same customer nearby", [sale(2, "P5550001", { customer: other, deposit: 300 })], "needs_answer", ["same_customer_other_job"], { bookings: [booking("b1", "5559999", other)] }],
    ["same sale on another job", [sale(2, "P5550001", { customer: other })], "do_not_file", ["already_under_other_job"], { bookings: [booking("b1", "5559999", other)] }],
    ["auto deal", [sale(2, "P5550001", { merchant: "" })], "do_not_file", ["auto_deal"], { auto: ["5550001"] }],
    ["refund on either tab", [sale(2, "P5550001", { refunded: "Refund" })], "do_not_file", ["refunded"], { refunds: ["P5550001"] }],
  ];
  for (const [name, rows, status, reasons, over] of cases) {
    const { open, totals } = await read(inputs(rows, over));
    assert.deepEqual(open.map((s) => [s.status, s.reasons.map((r) => r.code)]), [[status, reasons]], name);
    assert.equal(open[0]!.lead === null, status === "do_not_file", name);
    assert.equal(totals.on_sheet, totals.filed + totals.ready + totals.needs_answer + totals.do_not_file, name);
  }

  const data = await read(inputs([
    sale(2, "P5550001", { agent: "Rep Uno", binder: 600 }), sale(3, "5550002", { customer: other }),
    sale(4, "P5550003", { source: "Referral" }), sale(5, "P5550004", { book_date: "2026-12-27" }), sale(6, "P5550005", { book_date: "" }),
  ], { bookings: [booking("b1", "P5550002", other, { lead_ref: "l1", deposit_amount: 400 })], issues: [{ tab: "Booked Deals", row: 6, column: "Book Date", reason: "unreadable_date" }] }));
  assert.deepEqual(data.totals, { on_sheet: 3, filed: 1, ready: 2, needs_answer: 0, do_not_file: 0 });
  assert.deepEqual(data.filed.map((f) => [f.booking_id, f.has_lead, f.differences]), [["b1", true, ["money"]]]);
  assert.deepEqual(data.undated_rows, { count: 1, latest: [6] });
  const [first, referral] = data.open;
  assert.deepEqual([first!.job_no, first!.agents, first!.merchant, first!.source, first!.notes.map((n) => n.code)],
    ["P5550001", ["Rep One"], "Elavon", "10best Inbounds", ["binder_over_deposit"]]);
  assert.deepEqual([referral!.kind, referral!.lead!.reason], ["referral", "referral"]);
});

test("the lead follows the booking form's rules and never holds a sale back", async () => {
  const LID = "0A1B2C3D-0000-4000-8000-000000000000";
  const asked: unknown[] = [];
  const found = (id: string, matched_by: FoundLead["matched_by"], state = {}): FoundLead => ({ model: "FormLead", matched_by, lead: { _id: id, ...state } });
  const { open } = await read(inputs([
    sale(2, "P5550001", { lid: LID }), sale(3, "P5550002", { lid: "n/a" }), sale(4, "P5550003"), sale(5, "P5550004"),
    sale(6, "P5550005", { lid: LID, binder: 1 }), sale(7, "P5550005", { lid: "auto-lid-1", customer: "Customer GGGG" }), // the correction's LID, in the older format
  ]), async (lookup) => {
    asked.push(lookup);
    if (lookup.leadId) return [found("typed", ["lead_id"]), found("other", ["job_number"])];
    if (lookup.jobNo === "P5550002") return [found("by-job", ["job_number"])];
    if (lookup.jobNo === "P5550003") return [found("taken", ["job_number"], { booked: "b9" })];
    throw new Error("lookup down");
  });
  assert.deepEqual(asked, [{ jobNo: "P5550001", leadId: LID }, { jobNo: "P5550002" }, { jobNo: "P5550003" }, { jobNo: "P5550004" }, { jobNo: "P5550005", leadId: "auto-lid-1" }]);
  assert.deepEqual(open.map((s) => [s.status, s.lead!.would_link?.lead_id ?? null, s.lead!.reason]), [
    ["ready", "typed", null], ["ready", "by-job", null], ["ready", null, "lead_already_booked"], ["ready", null, "matching_unavailable"], ["ready", "typed", null],
  ]);
});
