import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import mongoose from "mongoose";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import { BookedLead } from "../../models/BookedLead";
import { CancelledLead } from "../../models/CancelledLead";
import { FormLead } from "../../models/FormLead";
import { getRecordSheetStatus, getSheetSyncJobStatuses, getSheetSyncQueue, receiptJob, recordSheetStage, retrySheetSyncJobs } from "./adminSheetSync.service";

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
function chain(result: unknown, calls: Record<string, unknown> = {}) {
  const q: any = {
    sort: (value: unknown) => ((calls.sort = value), q),
    skip: (value: unknown) => ((calls.skip = value), q),
    limit: (value: unknown) => ((calls.limit = value), q),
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

test("getSheetSyncJobStatuses lists every record each job writes, sanitized, and names retired ids", async () => {
  const oid = () => new mongoose.Types.ObjectId().toString();
  const [bookingId, leadId, cancellationId] = [oid(), oid(), oid()];
  const [chainJob, cancelJob, leadJob, deleteJob, retired] = [oid(), oid(), oid(), oid(), oid()];
  const secretRow = (tab: string, row?: number) => ({ target: tab, spreadsheet_id: "sheet-secret-id", tab_name: tab, status: row ? "synced" : "pending", row_number: row });
  const docs: Record<string, unknown> = {
    [bookingId]: { lead_ref: new mongoose.Types.ObjectId(leadId), lead_model: "FormLead", sheet_sync: [secretRow("Booked Deals", 812)] },
    [leadId]: { duplicate: false, source_company: "tbm_leads", sheet_sync: [secretRow("Forms")] },
    [cancellationId]: { booked_lead: new mongoose.Types.ObjectId(bookingId), sheet_sync: [secretRow("Cancelled Deals", 40)] },
  };
  const job = (id: string, resource: string, entity_model: string, entity_id: string, status: string) =>
    ({ _id: new mongoose.Types.ObjectId(id), resource, entity_model, entity_id, status, attempts: 1, last_error: "secret detail", lease_owner: "worker-1", tombstone: { previous_targets: [secretRow("Booked Deals", 9)] } });
  const originals = { find: SheetSyncJob.find, booked: BookedLead.findById, cancelled: CancelledLead.findById, form: FormLead.findById, mode: process.env.SHEET_SYNC_MODE };
  (SheetSyncJob as any).find = () => chain([
    job(chainJob, "booking_chain", "BookedLead", bookingId, "synced"),
    job(cancelJob, "cancellation_chain", "CancelledLead", cancellationId, "processing"),
    job(leadJob, "source_lead", "FormLead", leadId, "pending"),
    job(deleteJob, "delete_booked_lead", "BookedLead", oid(), "failed"),
  ]);
  for (const model of [BookedLead, CancelledLead, FormLead] as any[]) model.findById = (id: string) => chain(docs[id] ?? null);
  try {
    process.env.SHEET_SYNC_MODE = "queued";
    const status = await getSheetSyncJobStatuses({ ids: [chainJob, cancelJob, leadJob, deleteJob, retired] });
    const summary = status.jobs.map((entry) => [
      entry.stage,
      entry.records.map((record) => `${record.record}:${record.expected_tabs.join("+")}:${record.rows.map((row) => `${row.tab_name}@${row.row_number ?? "-"}`).join("+")}${record.removal ? ":removal" : ""}`),
    ]);
    assert.deepEqual(summary, [
      ["written", ["booking:Booked Deals:Booked Deals@812", "lead:Forms:Forms@-"]],
      ["in_process", ["cancellation:Cancelled Deals:Cancelled Deals@40", "booking:Booked Deals:Booked Deals@812", "lead:Forms:Forms@-"]],
      ["created", ["lead:Forms:Forms@-"]],
      ["failed", ["booking:::removal"]],
    ]);
    assert.deepEqual(status.missing, [retired], "a retired job is reported, not an error");
    assert.doesNotMatch(JSON.stringify(status), /secret detail|worker-1|sheet-secret-id|previous_targets/);
    process.env.SHEET_SYNC_MODE = "legacy";
    const legacy = await getSheetSyncJobStatuses({ ids: [chainJob] });
    assert.equal(legacy.jobs[0].stage, "not_tracked", "outside queued mode a job never reads written");
  } finally {
    (SheetSyncJob as any).find = originals.find;
    (BookedLead as any).findById = originals.booked;
    (CancelledLead as any).findById = originals.cancelled;
    (FormLead as any).findById = originals.form;
    restoreEnv("SHEET_SYNC_MODE", originals.mode);
  }
});

test("getSheetSyncQueue walks the status index newest due first, pages, counts without scanning synced, and never leaks error or lease data", async () => {
  const filters: unknown[] = [];
  const counted: unknown[] = [];
  const calls: Record<string, unknown> = {};
  const job = (status: string, resource = "booking_chain") => ({
    _id: new mongoose.Types.ObjectId(), status, resource, operation: "booked_lead.update", entity_model: "BookedLead", entity_id: "b".repeat(24),
    attempts: 2, last_error: "secret detail", lease_owner: "worker-1", tombstone: { previous_targets: [{ spreadsheet_id: "sheet-secret-id" }] }, coalescing_key: "booking_chain:x",
  });
  const originals = { find: SheetSyncJob.find, count: SheetSyncJob.countDocuments, estimate: SheetSyncJob.estimatedDocumentCount, mode: process.env.SHEET_SYNC_MODE };
  const counts = [3, 2, 5, 1];
  (SheetSyncJob as any).countDocuments = (filter: unknown) => {
    counted.push(filter);
    return Promise.resolve(counts[counted.length - 1]);
  };
  (SheetSyncJob as any).estimatedDocumentCount = () => Promise.resolve(1000);
  (SheetSyncJob as any).find = (filter: unknown) => {
    filters.push(filter);
    return chain([job("failed"), job("failed", "delete_booked_lead"), job("failed")], calls);
  };
  try {
    process.env.SHEET_SYNC_MODE = "queued";
    const queue = await getSheetSyncQueue({ view: "failed", limit: 2, page: 2 });
    assert.deepEqual(filters[0], { status: { $in: ["failed"] } });
    assert.deepEqual(calls, { sort: { due_at: -1, priority: 1, createdAt: -1 }, skip: 2, limit: 3 }, "the index read backwards; page 2 skips one page, one extra row means another page");
    assert.deepEqual(counted.slice(0,3), [{ status: { $in: ["pending", "retrying", "processing"] } }, { status: { $in: ["failed"] } }, { status: "cancelled" }], "synced is never counted by scan");
    assert.deepEqual([queue.counts, queue.approximate_counts], [{ awaiting: 3, failed: 2, stuck:1, synced: 990 }, ["synced"]]);
    assert.equal(queue.has_next_page, true);
    assert.deepEqual(queue.items.map((item) => [item.stage, item.removal]), [["failed", false], ["failed", true]]);
    assert.doesNotMatch(JSON.stringify(queue), /secret detail|worker-1|sheet-secret-id|coalescing|tombstone/);
    process.env.SHEET_SYNC_MODE = "legacy";
    counted.length = 0;
    assert.equal((await getSheetSyncQueue({ view: "failed", limit: 2, page: 1 })).items[0]!.stage, "not_tracked");
  } finally {
    (SheetSyncJob as any).find = originals.find;
    (SheetSyncJob as any).countDocuments = originals.count;
    (SheetSyncJob as any).estimatedDocumentCount = originals.estimate;
    restoreEnv("SHEET_SYNC_MODE", originals.mode);
  }
});
