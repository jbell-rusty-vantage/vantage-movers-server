import assert from "node:assert/strict";
import test from "node:test";
import { applyOwnerRefundsBackfill, parseCsv, planOwnerRefundsBackfill, type BookingSnapshot, type RefundsDependencies } from "./ownerRefundsBackfill";

const HEADER = "approve (Y/N),tier,job,owner_rows,owner_source,status,kind,agent,customer,book_date,refund_request_date,owner_deposit_total,mongo_booking_id,mongo_job,mongo_customer,mongo_book_date,mongo_deposit,proposed_action,proposed_cancel_date,proposed_refund_amount,flags";
const id = (n: number) => n.toString(16).padStart(24, "0");
const row = (approve: string, n: number, tier = "A1_strong", amount = "1000") =>
  `${approve},${tier},555000${n},${100 + n},Refunds tab,refunded,refunded,Nick,"Pat, Doe",2026-06-01,2026-06-10,${amount},${id(n)},555000${n},Pat Doe,2026-06-01,${amount},Create cancellation,2026-06-10,${amount},`;

function fakeDeps(bookings: Record<string, Partial<BookingSnapshot>>, database = "vantage") {
  const calls: Array<{ data: Record<string, unknown>; key: string }> = [];
  const deps: RefundsDependencies = {
    connect: async () => {},
    database: () => database,
    loadBooking: async (bid) => bookings[bid] ? { _id: bid, job_no: null, deposit_amount: 1000, cancelled: null, domain_revision: 3, ...bookings[bid] } : null,
    createCancellation: async ({ data, context }) => { calls.push({ data, key: context.idempotency_key }); return {}; },
  };
  return { deps, calls };
}
const owner = { actor_type: "owner", actor_role: "owner", actor_id: "u1", actor_label: "Owner", request_id: "r1", origin: "vantage_admin" } as const;

// Safety guard: only approved, still-valid rows of the chosen tiers become Cancellations; apply is checksum/database bound.
test("plan selects only approved still-valid rows and apply is bound to the plan", async () => {
  const csv = [HEADER,
    row("Y", 1),                       // create
    row("", 2),                        // not approved
    row("Y", 3),                       // already cancelled
    row("Y", 4),                       // deposit changed in Mongo
    row("Y", 5),                       // job number changed
    row("Y", 6, "A2_strong_amount_differs"), // tier not selected
    row("Y", 1),                       // duplicate booking in CSV
  ].join("\n");
  assert.equal(parseCsv(csv)[0]!.customer, "Pat, Doe");
  const { deps, calls } = fakeDeps({
    [id(1)]: { job_no: "P5550001" }, [id(2)]: { job_no: "5550002" }, [id(3)]: { job_no: "5550003", cancelled: id(99) },
    [id(4)]: { job_no: "5550004", deposit_amount: 500 }, [id(5)]: { job_no: "5559999" },
  });
  const plan = await planOwnerRefundsBackfill({ csvText: csv }, deps);
  assert.deepEqual(plan.totals.skipped_by_reason, { not_approved: 1, already_cancelled: 1, deposit_changed: 1, job_number_changed: 1, duplicate_booking_in_csv: 1 });
  assert.equal(plan.totals.to_create, 1);
  assert.equal(plan.totals.to_create_amount, 1000);

  await assert.rejects(applyOwnerRefundsBackfill(plan, { checksum: "x", expectedDatabase: "vantage", actor: owner }, deps), /checksum/);
  await assert.rejects(applyOwnerRefundsBackfill(plan, { checksum: plan.checksum, expectedDatabase: "other", actor: owner }, deps), /Database mismatch/);

  const result = await applyOwnerRefundsBackfill(plan, { checksum: plan.checksum, expectedDatabase: "vantage", actor: owner }, deps);
  assert.deepEqual(result.created, [id(1)]);
  assert.equal(calls.length, 1);
  assert.deepEqual({ ...calls[0]!.data, notes: undefined }, {
    booked_lead: id(1), cancel_date: "2026-06-10", refund_amount: 1000, reason: "Refunded", notes: undefined, cancelled_by: "Owner refunds backfill",
  });
  assert.equal(calls[0]!.key, `owner-refunds:${id(1)}:101`);
});
