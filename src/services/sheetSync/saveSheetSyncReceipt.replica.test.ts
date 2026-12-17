import assert from "node:assert/strict";
import { after, test } from "node:test";
import mongoose from "mongoose";
import { getMongoDatabaseName } from "../../config/domain/runtime";
import { connectMongo, withTransaction } from "../../db";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import { collectSaveSheetSyncJobs } from "./saveSheetSyncCollector";
import { persistSheetSyncIntent } from "./sheetSyncCoordinator";

const bookingId = new mongoose.Types.ObjectId().toString();
const originalMode = process.env.SHEET_SYNC_MODE;

async function replicaReady(t: { skip: (reason: string) => void }) {
  if (process.env.GRANOT_LIFECYCLE_REPLICA_TESTS !== "true") {
    t.skip("Replica-set proof is opt-in via GRANOT_LIFECYCLE_REPLICA_TESTS=true.");
    return false;
  }
  if (!/^testvantagemovers(?:_[a-z0-9]+)?$/i.test(getMongoDatabaseName())) {
    t.skip("Replica-set proof requires TEST_MODE=true before process start.");
    return false;
  }
  await connectMongo();
  const hello = await mongoose.connection.db?.admin().command({ hello: 1 });
  if (!hello?.setName) {
    t.skip("Connected Mongo is not a replica set.");
    return false;
  }
  return true;
}

after(async () => {
  if (originalMode === undefined) delete process.env.SHEET_SYNC_MODE;
  else process.env.SHEET_SYNC_MODE = originalMode;
  if (mongoose.connection.readyState === 1) {
    await SheetSyncJob.deleteMany({ entity_id: bookingId });
    await mongoose.disconnect();
  }
});

/** One committed dashboard save of the booking, as its receipt sees it. */
async function save() {
  const { jobs } = await collectSaveSheetSyncJobs(() =>
    withTransaction((session) =>
      persistSheetSyncIntent({ resource: "booking_chain", operation: "booked_lead.update", bookingId }, session),
    ),
  );
  assert.equal(jobs.length, 1);
  return jobs[0];
}

test("a save that joins a pending job reports that job; after it syncs the next save gets its own", async (t) => {
  if (!(await replicaReady(t))) return;
  process.env.SHEET_SYNC_MODE = "queued";

  const first = await save();
  const second = await save();
  assert.equal(first.coalesced, false);
  assert.equal(second.coalesced, true, "the second save joined the queued write");
  assert.equal(second.job_id, first.job_id, "and names the job it joined");

  await SheetSyncJob.updateOne({ _id: first.job_id }, { $set: { status: "synced" } });
  const third = await save();
  assert.equal(third.coalesced, false);
  assert.notEqual(third.job_id, first.job_id, "a synced job is never reused for a new save");
  assert.equal(await SheetSyncJob.countDocuments({ entity_id: bookingId }), 2);
});
