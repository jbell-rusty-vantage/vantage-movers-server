import test from "node:test";
import assert from "node:assert/strict";
import { verifyFields, type RecordData } from "./verifyFields";
import { sheetContainsSchema } from "../../validation/v1/sheetSync.validation";

const date = new Date("2026-05-06T12:00:00Z");
const docs: Record<string, RecordData> = {
  FormLead: {
    _id: "lead",
    booked: "booking",
    cancelled: "cancel",
    sheet_sync: [{ target: "master_forms", row_number: 177, status: "synced" }],
  },
  BookedLead: {
    _id: "booking",
    job_no: "TEST",
    book_date: date,
    cancelled: "cancel",
    lead_model: "FormLead",
    lead_ref: "lead",
    deposit_amount: 534.06,
    total_binder_amount: 1002,
    sheet_sync: [{ target: "master_booked", row_number: 24, status: "synced" }],
  },
  CancelledLead: {
    _id: "cancel",
    booked_lead: "booking",
    job_no: "TEST",
    cancel_date: date,
    lead_model: "FormLead",
    lead_ref: "lead",
    refund_amount: 0,
    sheet_sync: [],
  },
};
const rows = {
  Forms: { row: 221, cells: { "Mongo ID": "lead", Booked: "booked", "Booked Date": "5/6/2026", Cancelled: "cancelled" } },
  "Booked Deals": {
    row: 23,
    cells: {
      "Mongo ID": "booking",
      "Job No": "TEST",
      "Book Date": "2026-05-06",
      "Mongo Lead ID": "lead",
      "Binder Amount": "$1,002.00",
      "Deposit Amount": "534.06",
      Cancelled: "cancelled",
    },
  },
  "Cancelled Deals": {
    row: 4,
    cells: {
      "Mongo ID": "cancel",
      "Job No": "TEST",
      "Cancel Date": "2026-05-06",
      "Lead Mongo ID": "lead",
      "Refund Amount": "$0.00",
    },
  },
};
test("fictional linked regression finds moved rows without saved evidence and checks every field", async () => {
  const run = async (change: Record<string, string> = {}, mode = "") => {
    const reads = new Set<string>();
    const result = await verifyFields(
      { entity_model: "CancelledLead", ids: ["cancel"] },
      {
        load: async (model) => [docs[model]],
        read: async (tab) => {
          assert.ok(!reads.has(tab.tabName));
          reads.add(tab.tabName);
          if (mode === "partial" && tab.tabName === "Duplicate Forms") throw Error();
          if (mode === "wrong" && tab.tabName === "Duplicate Forms") return [rows.Forms];
          const r = rows[tab.tabName as keyof typeof rows];
          if (!r || (mode === "wrong" && tab.tabName === "Forms") || (mode === "missing" && r.row === 4)) return [];
          if (mode === "duplicate" && r.row === 4) return [r, r];
          return [{ ...r, cells: { ...r.cells, ...change } }];
        },
      },
    );
    return result.items[0];
  };
  const pass = await run();
  assert.equal(pass.outcome, "Verified");
  assert.deepEqual(
    pass.targets.map((t) => t.rows[0]).sort((a, b) => a - b),
    [4, 23, 221],
  );
  for (const field of ["Refund Amount", "Deposit Amount", "Binder Amount", "Booked", "Cancelled", "Mongo Lead ID", "Lead Mongo ID", "Book Date", "Job No"]) {
    const fail = await run({ [field]: "" });
    assert.equal(fail.outcome, "Issues");
    assert.ok(fail.targets.some((t) => t.fields.includes(field)));
  }
  for (const mode of ["partial", "wrong", "missing", "duplicate"]) {
    assert.equal((await run({}, mode)).outcome, "Issues");
  }
  assert.throws(() => sheetContainsSchema.parse({ entity_model: "BookedLead", ids: Array(26).fill("a".repeat(24)) }));
});

test("qualified calls, ordinary bookings, referrals and intentionally hidden leads use only eligible projections", async () => {
  const qualified = {
    call_log_id: "fake",
    duration_seconds: 120,
    ingestion_source: "call_log_sync",
    qualification_reason: "call_log_inbound_target_answered_over_120s",
  };
  for (const duplicate of [true, false]) {
    const doc = { _id: "call", duplicate, ringcentral: qualified };
    const result = await verifyFields(
      { entity_model: "CallLead", ids: ["call"] },
      {
        load: async () => [doc],
        read: async (t) =>
          t.tabName === (duplicate ? "Duplicate Calls" : "Calls")
            ? [{ row: 3, cells: { "Mongo ID": "call", Booked: "", "Booked Date": "", Cancelled: "" } }]
            : [],
      },
    );
    assert.equal(result.items[0].outcome, "Verified");
  }
  for (const flag of ["is_referral_booking", "is_leadless_booking"]) {
    const result = await verifyFields(
      { entity_model: "BookedLead", ids: ["booking"] },
      {
        load: async () => [{ _id: "booking", job_no: "TEST", book_date: date, [flag]: true }],
        read: async (t) =>
          t.tabName === "Booked Deals"
            ? [
                {
                  row: 55,
                  cells: {
                    "Mongo ID": "booking",
                    "Mongo Lead ID": "",
                    "Binder Amount": "",
                    "Deposit Amount": "",
                    "Job No": "TEST",
                    "Book Date": "2026-05-06",
                    Cancelled: "",
                  },
                },
              ]
            : [],
      },
    );
    assert.equal(result.items[0].outcome, "Verified");
    assert.equal(result.items[0].targets.length, 1);
  }
  let calls = 0;
  const skipped = await verifyFields(
    { entity_model: "FormLead", ids: ["hidden"] },
    {
      load: async () => [{ _id: "hidden", no_sync: true }],
      read: async () => {
        calls++;
        return [];
      },
    },
  );
  assert.equal(skipped.items[0].outcome, "Skipped");
  assert.equal(calls, 0);
});
