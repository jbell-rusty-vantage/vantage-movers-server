import assert from "node:assert/strict";
import { test } from "node:test";
import { compareBookingRecords, type ComparisonScope, type RecordComparisonDeps } from "./recordComparison";

const DAY = "2026-12-28";
const sale = (row: number, job: string, over = {}) => ({
  row, job, book_date: DAY, agent: "Rep One", customer: `Customer ${"ABCDEFGH"[row]!.repeat(4)}`, deposit: 500, binder: 500, source: "10best Inbounds", refunded: "", ...over,
});
const booking = (id: string, job_no: string, customer_name: string, over = {}) => ({
  _id: id, job_no, customer_name, book_date: new Date(`${DAY}T00:00:00Z`), deposit_amount: 500, total_binder_amount: 500, source: "10best Inbounds",
  agent_allocations: [{ agent: "a1", agent_name_snapshot: "Rep One" }], ...over,
});

test("a sale agrees only when the Owner's sheet, Mongo and both Master sheets all say the same", async () => {
  const verified: string[][] = [];
  const outcomes: Record<string, "Verified" | "Issues"> = { b1: "Verified", b2: "Verified", b3: "Issues", b5: "Verified" };
  const load = async () => ({
    workbook: {
      rows: { booked: [sale(1, "P5550001"), sale(2, "P5550002"), sale(3, "P5550003"), sale(4, "P5550004"), sale(6, "P5550006"), sale(7, "P5550007", { book_date: "2026-12-20" })], qa: [], auto: [], refunds: [] },
      rows_per_tab: { booked: 6, qa: 0, auto: 0, refunds: 0 }, issues: [],
    },
    records: {
      bookings: [
        booking("b1", "5550001", "Customer BBBB"), booking("b2", "P5550002", "Customer CCCC", { deposit_amount: 250 }), booking("b3", "P5550003", "Customer DDDD"),
        booking("b5", "P5550005", "Someone Else"), booking("b6", "P5550006", "Customer GGGG"),
      ],
      cancellations: [], customers: [], leads: [], agents: [{ _id: "a1", name: "Rep One", normalized_name: "rep one" }],
      granularities: [], labelMappings: [], links: [], bookingCases: [], openReleaseJobs: [],
    },
  }) as never;
  const read = async (scope: ComparisonScope, over: RecordComparisonDeps = {}) => {
    const outcome = await compareBookingRecords({} as never, scope, {
      state: { switches: async () => ({ run: true, conflicts: true }) }, sheetId: () => "sheet", load,
      verify: async (ids) => {
        verified.push(ids);
        return ids.filter((id) => outcomes[id]).map((id) => ({
          id, entity_model: "BookedLead" as const, outcome: outcomes[id]!,
          targets: [{ model: "BookedLead" as const, id, workbook: "Master Booked", tab: "Booked Deals", rows: [9], fields: outcomes[id] === "Issues" ? ["Deposit Amount"] : [], status: outcomes[id] === "Issues" ? "Mismatch" as const : "Verified" as const }],
        }));
      },
      ...over,
    });
    assert.equal(outcome.status, "ok");
    return (outcome as Extract<typeof outcome, { status: "ok" }>).data;
  };

  const day = await read({ from: DAY, to: DAY });
  const verdicts = Object.fromEntries(day.sales.map((s) => [s.sale_id, s.verdict]));
  assert.deepEqual(verdicts, {
    5550001: "all_agree",
    5550002: "differences", // the deposit differs between the sheet and Mongo
    5550003: "differences", // Mongo matches the sheet, but Master Booked does not match Mongo
    5550004: "not_in_vantage",
    5550005: "not_on_owner_sheet",
    5550006: "differences", // the Master sheets were not checked, which is not agreement
  });
  assert.deepEqual(day.totals, { sales: 6, all_agree: 1, differences: 3, not_in_vantage: 1, not_on_owner_sheet: 1 });
  assert.deepEqual(verified, [["b1", "b2", "b3", "b5", "b6"]]);
  const mismatch = day.sales.find((s) => s.sale_id === "5550003")!;
  assert.deepEqual(mismatch.master_sheets!.rows, [{ record: "booking", workbook: "Master Booked", tab: "Booked Deals", status: "Mismatch", rows: [9], problems: ["Deposit Amount"] }]);

  // One job by any spelling; a job nobody holds is an empty answer, and nothing is asked of the Master sheets.
  verified.length = 0;
  for (const job_no of ["P5550001", "P 5550001"]) assert.deepEqual((await read({ job_no })).sales.map((s) => s.vantage?.booking_id), ["b1"]);
  assert.deepEqual((await read({ job_no: "5559999" })).totals.sales, 0);
  assert.deepEqual(verified, [["b1"], ["b1"]]);
});
