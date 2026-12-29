import assert from "node:assert/strict";
import { test } from "node:test";
import { OwnerWorkbookError, parseOwnerWorkbook, readOwnerWorkbook } from "./ownerWorkbook";

const heads = {
  booked: ["Timestamp", "Agent", "Book Date", "Job Number:", "Customer Name", "Binder Amount", "Deposit Amount", "Merchant", "Lead Source", "LID", "Refunded", "Refund Date"],
  qa: ["Timestamp", "Agent", "QA Date", "Job Number:", "Customer Name", "QA Amount", "Merchant", "Lead Source"],
  auto: ["Timestamp", "Agent", "Book Date", "Job Number", "Customer Name", "Deposit"],
  refunds: ["Refund Request Date", "Status", "Timestamp", "Agent", "Book Date", "Job Number:", "Customer Name", "Binder Amount", "Deposit Amount", "Merchant", "Lead Source"],
};
const tabs = (over: Partial<Record<keyof typeof heads, unknown[][]>> = {}) => ({
  booked: [heads.booked], qa: [heads.qa], auto: [heads.auto], refunds: [heads.refunds], ...over,
});
const code = (expected: string, mention: RegExp) => (e: unknown) =>
  e instanceof OwnerWorkbookError && e.code === expected && mention.test(e.message);

test("the Owner workbook parses by header name, reports unreadable cells and fails closed on a changed layout", async () => {
  // Column order and header punctuation may change; sheet row numbers count the header and blank rows.
  const { rows, rows_per_tab, issues } = parseOwnerWorkbook(tabs({
    booked: [
      ["Customer Name", "Job  Number", ...heads.booked.filter((h) => !/customer|job/i.test(h))],
      ["Pat Doe", "P5000001", "9/10/2026 9:42:52", "Rep One", "9/10/2026", "$1,002.00", "$534.06", "M1", "10best Inbounds"],
      ["", " "],
      ["Sam Roe", "5000002", "12/1/2026 10:00:00", "Rep Two", "", "$10.00", "$10.00", "M1", "Referral", "", "Refund"],
    ],
    qa: [heads.qa, ["", "Rep One", "13/45/2026", "P5000001", "Pat Doe", "250"]],
    refunds: [heads.refunds, ["2026-12-02", "refunded", "", "", "", "5000002", "Sam Roe", "$10.00", "see note"]],
  }));
  assert.deepEqual(rows.booked, [
    { row: 2, job: "P5000001", book_date: "2026-09-10", agent: "Rep One", customer: "Pat Doe", deposit: 534.06, binder: 1002, source: "10best Inbounds", refunded: "", merchant: "M1", lid: "" },
    { row: 4, job: "5000002", book_date: "2026-12-01", agent: "Rep Two", customer: "Sam Roe", deposit: 10, binder: 10, source: "Referral", refunded: "Refund", merchant: "M1", lid: "" },
  ]);
  assert.deepEqual([rows.qa![0]!.date, rows.qa![0]!.amount, rows.refunds![0]!.date, rows.refunds![0]!.amount], ["", 250, "2026-12-02", 0]);
  assert.deepEqual(rows_per_tab, { booked: 2, qa: 1, auto: 0, refunds: 1 });
  assert.deepEqual(issues, [
    { tab: "QA Deals", row: 2, column: "QA Date", reason: "unreadable_date" },
    { tab: "Refunds", row: 2, column: "Deposit Amount", reason: "unreadable_amount" },
  ]);

  assert.throws(() => parseOwnerWorkbook(tabs({ booked: [heads.booked.map((h) => (h === "Deposit Amount" ? "Deposit" : h))] })),
    code("column_missing", /"Booked Deals": column "Deposit Amount" is missing/));
  // Only filing needs Merchant and LID: losing one must not stop the daily Compare.
  const slim = heads.booked.filter((h) => h !== "Merchant" && h !== "LID");
  assert.deepEqual(parseOwnerWorkbook(tabs({ booked: [slim, slim.map(() => "x")] })).rows.booked.map((r) => [r.merchant, r.lid]), [["", ""]]);
  assert.throws(() => parseOwnerWorkbook(tabs({ auto: [] })), code("tab_empty", /Auto Deals/));

  const failing = (status: number, message: string) => ({
    spreadsheets: { values: { batchGet: async () => { throw Object.assign(new Error(message), { code: status, response: { status, data: { error: { code: status, message } } } }); } } },
  }) as never;
  await assert.rejects(readOwnerWorkbook("s", failing(403, "The caller does not have permission")), code("not_shared", /not shared/));
  await assert.rejects(readOwnerWorkbook("s", failing(404, "Requested entity was not found.")), code("not_found", /OWNER_BOOKED_DEALS_SHEET_ID/));
  await assert.rejects(readOwnerWorkbook("s", failing(400, "Unable to parse range: 'QA Deals'")), code("tab_missing", /QA Deals/));
});
