import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import mongoose from "mongoose";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import { BookedLead } from "../../models/BookedLead";
import { CancelledLead } from "../../models/CancelledLead";
import { getRecordSheetStatus, receiptJob, recordSheetStage, retrySheetSyncJobs } from "./adminSheetSync.service";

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

test("getRecordSheetStatus returns a sanitized receipt from the job that holds the latest save", async () => {
  const cancellationId = new mongoose.Types.ObjectId();
  const bookingId = new mongoose.Types.ObjectId();
  const olderActive = new mongoose.Types.ObjectId();
  const newerSynced = new mongoose.Types.ObjectId();
  const originals = {
    cancelled: CancelledLead.findById,
    booked: BookedLead.findById,
    find: SheetSyncJob.find,
    findOne: SheetSyncJob.findOne,
    mode: process.env.SHEET_SYNC_MODE,
  };
  (CancelledLead as any).findById = () =>
    chain({
      booked_lead: bookingId,
      sheet_sync: [{ target: "cancelled_deals", spreadsheet_id: "sheet-secret-id", tab_name: "Cancelled Deals", status: "synced", row_number: 514 }],
    });
  (BookedLead as any).findById = () =>
    chain({ sheet_sync: [{ target: "booked_deals", spreadsheet_id: "sheet-secret-id", tab_name: "Booked Deals", status: "pending" }] });
  // A newer job already synced, but the latest save coalesced onto an older job that is retrying.
  (SheetSyncJob as any).find = () =>
    chain([{ _id: olderActive, status: "retrying", resource: "cancellation_chain", attempts: 1, last_error: "secret detail", lease_owner: "worker-1" }]);
  (SheetSyncJob as any).findOne = () => chain({ _id: newerSynced, status: "synced", resource: "cancellation_chain", attempts: 1 });
  try {
    const query = { entity_model: "CancelledLead" as const, entity_id: cancellationId.toString() };
    process.env.SHEET_SYNC_MODE = "queued";
    const receipt = await getRecordSheetStatus(query);
    assert.equal(receipt.stage, "in_process");
    assert.equal(receipt.job!.id, olderActive.toString());
    assert.deepEqual(Object.keys(receipt.job!).sort(), ["attempts", "created_at", "id", "last_error_at", "resource", "status", "updated_at"]);
    assert.doesNotMatch(JSON.stringify(receipt), /secret detail|worker-1|sheet-secret-id/);
    assert.deepEqual(receipt.targets.map((t) => [t.record, t.tab_name, t.row_number]), [
      ["self", "Cancelled Deals", 514],
      ["booking", "Booked Deals", null],
    ]);
    // Outside queued mode a save writes no job, so an older job must not speak for it.
    process.env.SHEET_SYNC_MODE = "legacy";
    assert.equal((await getRecordSheetStatus(query)).stage, "not_tracked");
  } finally {
    (CancelledLead as any).findById = originals.cancelled;
    (BookedLead as any).findById = originals.booked;
    (SheetSyncJob as any).find = originals.find;
    (SheetSyncJob as any).findOne = originals.findOne;
    restoreEnv("SHEET_SYNC_MODE", originals.mode);
  }
});

test("receiptJob prefers an active job, processing or retrying first, over the latest finished one", () => {
  const job = (id: string, status: string) => ({ _id: new mongoose.Types.ObjectId(id.padStart(24, "0")), status });
  const synced = job("9", "synced");
  const cases: Array<[Array<ReturnType<typeof job>>, ReturnType<typeof job> | null, string | null]> = [
    [[], synced, "synced"],
    [[job("1", "pending")], synced, "pending"],
    [[job("2", "pending"), job("1", "processing")], synced, "processing"],
    [[], null, null],
  ];
  for (const [active, latest, expected] of cases) {
    assert.equal(receiptJob(active, latest)?.status ?? null, expected);
  }
});
