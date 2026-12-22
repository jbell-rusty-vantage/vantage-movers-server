import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { connectMongo } from "../../db";
import { classifyBookingCompare, type VantageBooking } from "./classify";
import { BOOKING_CONFLICTS_COLLECTION, decideBookingConflict, listBookingConflicts, previewBookingConflicts, reconcileBookingConflicts } from "./conflictStore";
import type { ConflictDocument } from "./conflicts";

test("conflicts reconcile, list and take one decision per fingerprint", async (t) => {
  if (process.env.GRANOT_LIFECYCLE_REPLICA_TESTS !== "true") return t.skip("requires disposable replica");
  assert.equal(process.env.TEST_MODE, "true");
  assert.match(process.env.MONGO_URI ?? "", /^mongodb:\/\/127\.0\.0\.1:/);
  await connectMongo();
  t.after(() => mongoose.disconnect());
  const db = mongoose.connection.db!;
  assert.match(db.databaseName, /^testvantagemovers/);
  await db.collection(BOOKING_CONFLICTS_COLLECTION).deleteMany({});

  const results = (deposit: number) => classifyBookingCompare({
    owner: { booked: ["5000001", "5000002"].map((job, i) => ({ row: i + 2, job, book_date: "2026-09-10", agent: "Bob", customer: "Pat Doe", deposit, binder: 500, source: "A" })) },
    vantage: ["5000001", "5000002"].map((job): VantageBooking => ({ id: `b${job}`, job_no: job, book_date: "2026-09-10", customer: "Pat Doe", deposit: 500, binder: 500, agents: ["Ann"], source: "A" })),
  }, { from: "2026-04-30", currentFrom: "2026-09-01" });
  const owner = { id: "o1", label: "Owner" };
  const run = (n: number) => ({ run_id: `r${n}`, at: new Date(Date.UTC(2026, 11, n)) });

  assert.equal((await reconcileBookingConflicts(db, results(200), run(1))).opened, 4);
  assert.deepEqual((await previewBookingConflicts(db, results(200), run(2))).counts.unchanged, 4, "stored documents equal freshly derived ones");
  const open = await listBookingConflicts(db, "open");
  assert.deepEqual([open.items[0]!._id, open.counts], ["5000001:money", { by_state: { open: 4, resolved: 0, dismissed: 0 }, open_by_kind: { money: 2, agent: 2 }, money_at_stake: 600 }]);

  const { _id, fingerprint } = open.items[0]!;
  const keep = { action: "keep_as_is" as const, fingerprint, note: " ok " };
  assert.equal((await decideBookingConflict(db, _id, { ...keep, fingerprint: "0".repeat(64) }, owner)).status, "stale");
  const clicks = await Promise.all([1, 2, 3].map(() => decideBookingConflict(db, _id, keep, owner)));
  assert.deepEqual(clicks.map((c) => c.status).sort(), ["applied", "stale", "stale"]);
  assert.equal((await decideBookingConflict(db, "nope:money", keep, owner)).status, "not_found");
  assert.equal((await listBookingConflicts(db, "dismissed")).items[0]!.dismissal!.note, "ok");

  // A run that read before the Owner's click must not overwrite it.
  const stale = await previewBookingConflicts(db, [], run(3));
  await decideBookingConflict(db, _id, { action: "undo_keep_as_is", fingerprint }, owner);
  const { expected_revision, document } = stale.replacements.find((r) => r.document._id === _id)!;
  const { _id: key, ...replacement } = document;
  assert.equal((await db.collection<ConflictDocument>(BOOKING_CONFLICTS_COLLECTION).replaceOne({ _id: key, revision: expected_revision }, replacement)).matchedCount, 0);

  assert.equal((await reconcileBookingConflicts(db, [], run(4))).resolved, 4);
  assert.deepEqual((await listBookingConflicts(db, "resolved")).counts.by_state, { open: 0, resolved: 4, dismissed: 0 });
});
