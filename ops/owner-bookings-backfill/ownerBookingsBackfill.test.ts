import assert from "node:assert/strict";
import test from "node:test";
import {
  applyOwnerBookingsBatch, planOwnerBookingsBackfill, reviewCsv, rollbackOwnerBookingsBatch,
  type ApplyDependencies, type OwnerRow, type PlanSnapshot,
} from "./ownerBookingsBackfill";

let n = 0;
const row = (job: string, agent: string, date: string, deposit: number, binder: number, extra: Record<string, string> = {}): OwnerRow => ({
  __row: ++n, Timestamp: `${date} 10:00:00`, Agent: agent, "Book Date": date, "Job Number:": job, "Customer Name": `Cust ${job.replace(/\d/g, (d) => "abcdefghij"[Number(d)]!)}`,
  "Binder Amount": `$${binder}`, "Deposit Amount": `$${deposit}`, Merchant: "Elavon CC", "Lead Source": "TBM Forms", LID: "", Refunded: "", "Refund Date": "", ...extra,
});
const entry = (name: string, active = true) => ({ id: `id-${name}`, name, normalized_name: name.toLowerCase(), aliases: [], active });

const snapshot = (): PlanSnapshot => ({
  database: "vantage",
  bookedDigits: new Set(["5550009"]),
  bookedByCustomer: new Map([["cust p", [{ job_no: "P5550099", book_date: "2026-05-12" }]]]),
  agents: [entry("Nick"), entry("Mike", false), entry("Josh")],
  merchants: [entry("Elavon"), entry("Paper Check")],
  granularities: [{ id: "g-tbm", crm_label: "TBM Forms", channel: "form", active: true, company_slug: "tbm_leads", priority: 0 }],
  callsByDigits: new Map([["5550001", [{ model: "CallLead", id: "call-1", eligible: true }]]]),
  formsByLid: new Map(),
  openGranotCasesByDigits: new Map([["5550002", ["case-1"]]]),
});

const workbook = {
  "Booked Deals": [
    row("P5550001", "Nick", "5/2/2026", 1000, 800),                                   // A, call lead candidate
    row("P5550002", "Mike", "5/3/2026", 500, 500),                                    // A, inactive agent, open case
    row("P5550002", "Mike", "5/3/2026", 500, 500),                                    //   identical duplicate
    row("P5550003", "Nick", "5/4/2026", 600, 700), row("P5550003", "Josh", "5/4/2026", 400, 300), // B split
    row("P5550004", "Nick", "5/5/2026", 900, 900), row("P5550004", "Nick", "6/9/2026", 300, 900), // H extra payment
    row("P5550005", "Nick", "5/6/2026", 800, 800, { Merchant: "Paypal" }),            // C merchant
    row("P5550006", "Nick", "5/7/2026", 700, 700),                                    // X auto
    row("P5550007", "Josh", "5/8/2026", 650, 650, { "Lead Source": "Referral" }),      // A referral, refunded
    row("P5550008", "Nick", "5/9/2026", 1200, 1000), row("P5550008", "Nick", "5/9/2026", 1200, 1010), // B correction
    row("P5550009", "Nick", "5/10/2026", 100, 100),                                   // already booked
    row("P5550010", "Nick", "9/2/2026", 100, 100),                                    // outside window
    row("P5550011", "Nick", "5/11/2026", 100, 100, { "Customer Name": "Cust  P." }),  // C same sale on another job
  ],
  "Auto Deals": [{ __row: 1, "Job Number": "5550006" }],
  Refunds: [{ __row: 7, "Job Number:": "P5550007", Status: "refunded", "Refund Request Date": "5/20/2026", "Deposit Amount": "$650" }],
  "QA Deals": [],
};

// Planner rules (E §4–§5): buckets, multi-row money, refund pairs, leads only as candidates, batches.
test("plan classifies Owner-only jobs and builds payloads and batches", () => {
  const plan = planOwnerBookingsBackfill({ workbook, ownerText: "{}", ownerSheet: "sheet", from: "2026-04-30", to: "2026-08-31", batchSize: 2 }, snapshot());
  const by = Object.fromEntries(plan.items.map((i) => [i.job_digits, i]));
  assert.deepEqual(Object.fromEntries(plan.items.map((i) => [i.job_digits, i.bucket])), {
    5550001: "A", 5550002: "A", 5550003: "B", 5550004: "H", 5550005: "C", 5550006: "X", 5550007: "A", 5550008: "B", 5550011: "C",
  });
  assert.deepEqual(by["5550011"]!.reasons, ["same_customer_booked_on:P5550099"]);
  assert.equal(by["5550001"]!.lead_candidate?.id, "call-1");
  assert.deepEqual(by["5550002"]!.payload?.owner_rows, [2]);
  assert.ok(by["5550002"]!.flags.includes("inactive_agent:Mike"));
  assert.deepEqual(by["5550002"]!.open_granot_cases, ["case-1"]);
  assert.deepEqual(by["5550003"]!.payload?.agent_allocations, [{ agent_name: "Nick", binder_amount: 700 }, { agent_name: "Josh", binder_amount: 300 }]);
  assert.equal(by["5550003"]!.payload?.deposit_amount, 1000);
  assert.equal(by["5550004"]!.payload, null);
  assert.deepEqual(by["5550005"]!.reasons, ["merchant_unresolved:Paypal"]);
  assert.equal(by["5550007"]!.payload?.referral, true);
  assert.equal(by["5550007"]!.payload?.source_granularity_id, undefined);
  assert.deepEqual(by["5550007"]!.cancellation, { cancel_date: "2026-05-20", refund_amount: 650, reason: "Refunded", owner_row: 7 });
  assert.equal(by["5550008"]!.payload?.agent_allocations[0]!.binder_amount, 1010);
  assert.equal(by["5550001"]!.payload?.owner_timestamp, "2026-05-02T10:00:00");
  assert.equal(by["5550001"]!.payload?.source_granularity_id, "g-tbm");
  // Straight jobs first, then multi-row, refund pairs last.
  assert.deepEqual(plan.batches.map((b) => b.jobs), [["5550001", "5550002"], ["5550003", "5550008"], ["5550007"]]);
  assert.equal(reviewCsv(plan).split("\n")[1]!.split(",").slice(0, 4).join(","), ",1,5550001,A");
});

const owner = { actor_type: "owner", actor_role: "owner", actor_id: "u1", actor_label: "Owner", request_id: "r1", origin: "vantage_admin" } as const;

function fakeDeps(booked: Record<string, string> = {}) {
  const bookings = new Map<string, { domain_revision: number; booking_origin: string | null; plan_checksum: string | null; batch: number | null }>();
  const calls: string[] = [];
  const deps: ApplyDependencies = {
    connect: async () => {},
    database: () => "vantage",
    bookingIdByDigits: async (d) => booked[d] ?? null,
    loadBooking: async (id) => bookings.get(id) ?? null,
    backfill: async ({ data, context }) => {
      const digits = String(data.job_no).slice(1);
      const id = `b-${digits}`;
      booked[digits] = id;
      const prov = data.provenance as { plan_checksum: string; batch: number };
      bookings.set(id, { domain_revision: 0, booking_origin: "owner_backfill", plan_checksum: prov.plan_checksum, batch: prov.batch });
      calls.push(`create ${context.idempotency_key}`);
      return { command: { status: "applied" }, booking_id: id };
    },
    createCancellation: async ({ data }) => { calls.push(`cancel ${data.booked_lead} ${data.kind}`); bookings.get(String(data.booked_lead))!.domain_revision += 1; },
    deleteBooking: async ({ booking_id }) => { calls.push(`delete ${booking_id}`); bookings.delete(booking_id); },
  };
  return { deps, calls, bookings };
}

// Safety guards: checksum, batch, database and actor binding; approvals; no skipping ahead; rollback only unedited own rows.
test("apply is bound to the plan and approvals, and rollback deletes only unedited bookings of the run", async () => {
  const plan = planOwnerBookingsBackfill({ workbook, ownerText: "{}", ownerSheet: "sheet", from: "2026-04-30", to: "2026-08-31", batchSize: 2 }, snapshot());
  const [b1, , b3] = plan.batches;
  const approvals = (jobs: string[]) => ["approve (Y/N),batch,job", ...jobs.map((j) => `Y,1,${j}`)].join("\n");
  const base = { checksum: plan.checksum, batch: 1, batchChecksum: b1!.checksum, approvalsText: approvals(["5550001"]), expectedDatabase: "vantage", actor: owner };
  const { deps, calls, bookings } = fakeDeps();

  await assert.rejects(applyOwnerBookingsBatch(plan, { ...base, checksum: "x" }, deps), /Plan checksum/);
  await assert.rejects(applyOwnerBookingsBatch(plan, { ...base, batchChecksum: "x" }, deps), /Batch 1 checksum/);
  await assert.rejects(applyOwnerBookingsBatch(plan, { ...base, expectedDatabase: "other" }, deps), /Database mismatch/);
  await assert.rejects(applyOwnerBookingsBatch(plan, { ...base, actor: { ...owner, actor_type: "system", actor_role: "system" } }, deps), /Owner or Admin/);
  await assert.rejects(
    applyOwnerBookingsBatch(plan, { ...base, batch: 3, batchChecksum: b3!.checksum, approvalsText: approvals(["5550001", "5550007"]) }, deps),
    /Batch 1 has approved job 5550001 not booked yet/,
  );

  const r1 = await applyOwnerBookingsBatch(plan, base, deps);
  assert.deepEqual(r1.created.map((c) => c.job_digits), ["5550001"]);
  assert.deepEqual(r1.skipped, [{ job_digits: "5550002", reason: "not_approved" }]);
  const r3 = await applyOwnerBookingsBatch(plan, { ...base, batch: 3, batchChecksum: b3!.checksum, approvalsText: approvals(["5550001", "5550007"]) }, deps);
  assert.deepEqual(calls.slice(-2), [`create owner-bookings-backfill:v1:${plan.checksum.slice(0, 16)}:core:5550007`, "cancel b-5550007 refund"]);
  assert.equal(r3.created[0]!.domain_revision, 1);

  bookings.get("b-5550001")!.domain_revision = 5; // edited after apply
  assert.deepEqual((await rollbackOwnerBookingsBatch(r1, { expectedDatabase: "vantage", actor: owner }, deps)).skipped, [{ job_digits: "5550001", reason: "edited_after_apply" }]);
  assert.deepEqual((await rollbackOwnerBookingsBatch(r3, { expectedDatabase: "vantage", actor: owner }, deps)).deleted, ["b-5550007"]);
});
