import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import mongoose from "mongoose";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import { BookedLead } from "../../models/BookedLead";
import { CancelledLead } from "../../models/CancelledLead";
import { getRecordSheetStatus, recordSheetStage, retrySheetSyncJobs } from "./adminSheetSync.service";

const original: Record<string, unknown> = {
  find: SheetSyncJob.find,
  updateMany: SheetSyncJob.updateMany,
};
const originalEnv = {
  vercel: process.env.VERCEL,
  vercelEnv: process.env.VERCEL_ENV,
  sheetSyncQueueTopic: process.env.SHEET_SYNC_QUEUE_TOPIC,
};

afterEach(() => {
  for (const [key, value] of Object.entries(original)) {
    (SheetSyncJob as any)[key] = value;
  }
  restoreEnv("VERCEL", originalEnv.vercel);
  restoreEnv("VERCEL_ENV", originalEnv.vercelEnv);
  restoreEnv("SHEET_SYNC_QUEUE_TOPIC", originalEnv.sheetSyncQueueTopic);
});

/** Minimal chainable query stub that resolves to `result` on await/.lean(). */
function chain(result: unknown) {
  const q: any = {
    sort: () => q,
    skip: () => q,
    limit: () => q,
    select: () => q,
    lean: () => Promise.resolve(result),
    then: (resolve: (v: unknown) => void) => resolve(result),
  };
  return q;
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

test("retrySheetSyncJobs starts an admin drain instead of publishing a queue wake-up", async () => {
  process.env.VERCEL = "1";
  process.env.VERCEL_ENV = "preview";
  process.env.SHEET_SYNC_QUEUE_TOPIC = "sheet-sync-events-dev";
  let drainStarted = false;

  const id = new mongoose.Types.ObjectId();
  (SheetSyncJob as any).find = () => chain([{ _id: id }]);
  (SheetSyncJob as any).updateMany = () => Promise.resolve({ modifiedCount: 1 });

  const result = await retrySheetSyncJobs({ limit: 100 } as any, {
    startDrain: () => {
      drainStarted = true;
    },
  });

  assert.equal(result.requeued, 1);
  assert.equal(result.drain_started, true);
  assert.equal(drainStarted, true);
});

test("recordSheetStage maps outbox statuses to the receipt stages", () => {
  const cases: Array<[string | null, string]> = [
    ["pending", "created"],
    ["processing", "in_process"],
    ["retrying", "in_process"],
    ["synced", "written"],
    ["failed", "failed"],
    ["cancelled", "not_tracked"],
    [null, "not_tracked"],
  ];
  for (const [status, stage] of cases) {
    assert.equal(recordSheetStage(status), stage, String(status));
  }
});

test("getRecordSheetStatus returns a sanitized receipt with the cancelled booking's rows", async () => {
  const cancellationId = new mongoose.Types.ObjectId();
  const bookingId = new mongoose.Types.ObjectId();
  const jobId = new mongoose.Types.ObjectId();
  const originals = {
    cancelled: CancelledLead.findById,
    booked: BookedLead.findById,
    findOne: SheetSyncJob.findOne,
  };
  (CancelledLead as any).findById = () =>
    chain({ booked_lead: bookingId, sheet_sync: [{ target: "cancelled_deals", tab_name: "Cancelled Deals", status: "synced", row_number: 514 }] });
  (BookedLead as any).findById = () =>
    chain({ sheet_sync: [{ target: "booked_deals", tab_name: "Booked Deals", status: "pending" }] });
  (SheetSyncJob as any).findOne = () =>
    chain({ _id: jobId, status: "processing", resource: "cancellation_chain", attempts: 1, last_error: "secret detail", lease_owner: "worker-1" });
  try {
    const receipt = await getRecordSheetStatus({ entity_model: "CancelledLead", entity_id: cancellationId.toString() });
    assert.equal(receipt.stage, "in_process");
    assert.deepEqual(Object.keys(receipt.job!).sort(), ["attempts", "created_at", "id", "last_error_at", "resource", "status", "updated_at"]);
    assert.doesNotMatch(JSON.stringify(receipt), /secret detail|worker-1/);
    assert.deepEqual(receipt.targets.map((t) => [t.record, t.tab_name, t.row_number]), [
      ["self", "Cancelled Deals", 514],
      ["booking", "Booked Deals", null],
    ]);
  } finally {
    (CancelledLead as any).findById = originals.cancelled;
    (BookedLead as any).findById = originals.booked;
    (SheetSyncJob as any).findOne = originals.findOne;
  }
});
