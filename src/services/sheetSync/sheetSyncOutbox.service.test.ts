import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import mongoose from "mongoose";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import {
  enqueueSheetSyncJob,
  enqueueSheetSyncTombstone,
} from "./sheetSyncOutbox.service";
import { persistSheetSyncIntent } from "./sheetSyncCoordinator";
import express from "express";
import {
  collectSaveSheetSyncJobs,
  recordSaveSheetSyncJob,
  recordSaveSheetSyncReplay,
  saveSheetSyncAttemptGuard,
} from "./saveSheetSyncCollector";
import { saveSheetSyncReceiptMiddleware } from "./saveSheetSyncReceipt";

type FindOneAndUpdateCall = { filter: any; update: any; options: any };

const originalFindOneAndUpdate = SheetSyncJob.findOneAndUpdate as unknown;
const originalUpdateMany = SheetSyncJob.updateMany as unknown;
const originalMode = process.env.SHEET_SYNC_MODE;

afterEach(() => {
  (SheetSyncJob as any).findOneAndUpdate = originalFindOneAndUpdate;
  (SheetSyncJob as any).updateMany = originalUpdateMany;
  if (originalMode === undefined) {
    delete process.env.SHEET_SYNC_MODE;
  } else {
    process.env.SHEET_SYNC_MODE = originalMode;
  }
});

/** Stubs the upsert; `joinsExisting` makes it report that an active job was already there. */
function stubFindOneAndUpdate(joinsExisting = false): FindOneAndUpdateCall[] {
  const calls: FindOneAndUpdateCall[] = [];
  (SheetSyncJob as any).findOneAndUpdate = (filter: any, update: any, options: any) => {
    calls.push({ filter, update, options });
    return Promise.resolve({
      value: {
        _id: new mongoose.Types.ObjectId(),
        resource: update.$set.resource,
        entity_model: update.$set.entity_model,
        entity_id: update.$set.entity_id,
        due_at: update.$min?.due_at ?? new Date(),
        priority: update.$max?.priority ?? 0,
      },
      lastErrorObject: { updatedExisting: joinsExisting },
    });
  };
  return calls;
}

test("enqueueSheetSyncJob threads the caller session for atomic commit", async () => {
  const calls = stubFindOneAndUpdate();
  const session = { id: "fake-session" } as unknown as mongoose.ClientSession;

  await enqueueSheetSyncJob(
    { resource: "booking_chain", operation: "booked_lead.update", bookingId: "b1" },
    { session, createdBy: "api" },
  );

  assert.equal(calls[0].options.session, session);
  assert.equal(calls[0].filter.coalescing_key, "booking_chain:b1");
});

test("enqueueSheetSyncTombstone cancels the superseded upsert then writes the delete", async () => {
  const updateManyCalls: any[] = [];
  (SheetSyncJob as any).updateMany = (filter: any, update: any, options: any) => {
    updateManyCalls.push({ filter, update, options });
    return Promise.resolve({ modifiedCount: 1 });
  };
  const findCalls = stubFindOneAndUpdate();

  await enqueueSheetSyncTombstone(
    {
      resource: "delete_source_lead",
      entityModel: "CallLead",
      entityId: "lead-1",
      operation: "call_lead.delete",
      tombstone: { mongo_id: "lead-1", previous_targets: [] },
    },
    { targetHints: ["master_leads"] },
  );

  assert.equal(updateManyCalls.length, 1);
  assert.equal(updateManyCalls[0].filter.coalescing_key, "source_lead:CallLead:lead-1");
  assert.deepEqual(updateManyCalls[0].update.$set, {
    status: "cancelled",
    last_error: "superseded_by_delete_tombstone",
  });

  assert.equal(findCalls.length, 1);
  assert.equal(findCalls[0].filter.coalescing_key, "delete_source_lead:CallLead:lead-1");
  assert.equal(findCalls[0].update.$set.tombstone.mongo_id, "lead-1");
  assert.deepEqual(findCalls[0].update.$set.target_hints, ["master_leads"]);
  // Deletes bypass debounce: due immediately.
  assert.ok(findCalls[0].update.$min.due_at instanceof Date);
});

test("persistSheetSyncIntent returns and records the job each save created or joined, or none", async () => {
  const job = {
    resource: "source_lead" as const,
    operation: "call_lead.update",
    leadModel: "CallLead" as const,
    leadId: "lead-9",
  };
  const cases: Array<[mode: string, joinsExisting: boolean, expected: null | { coalesced: boolean }]> = [
    ["legacy", false, null],
    ["disabled", false, null],
    ["queued", false, { coalesced: false }],
    ["queued", true, { coalesced: true }],
  ];
  for (const [mode, joinsExisting, expected] of cases) {
    const calls = stubFindOneAndUpdate(joinsExisting);
    process.env.SHEET_SYNC_MODE = mode;
    const { result: ref, jobs } = await collectSaveSheetSyncJobs(() => persistSheetSyncIntent(job));
    assert.equal(calls.length, expected ? 1 : 0, `${mode}: outbox writes`);
    if (!expected) {
      assert.equal(ref, null, `${mode}: no job`);
      assert.deepEqual(jobs, [], `${mode}: nothing recorded`);
      continue;
    }
    assert.equal(calls[0].filter.coalescing_key, "source_lead:CallLead:lead-9");
    assert.equal(calls[0].options.includeResultMetadata, true);
    assert.deepEqual(
      { entity_model: ref!.entity_model, entity_id: ref!.entity_id, resource: ref!.resource, coalesced: ref!.coalesced },
      { entity_model: "CallLead", entity_id: "lead-9", resource: "source_lead", coalesced: expected.coalesced },
    );
    assert.deepEqual(jobs, [ref], "the save receipt names the same job");
  }
});

test("dashboard writes answer with the jobs they recorded; everything else is left as it was", async () => {
  process.env.SHEET_SYNC_MODE = "queued";
  const ref = (id: string) => ({ job_id: id.repeat(24), resource: "booking_chain" as const, entity_model: "BookedLead" as const, entity_id: "b".repeat(24), coalesced: false });
  const originalFind = SheetSyncJob.find;
  (SheetSyncJob as any).find = () => ({
    sort: () => ({ limit: () => ({ select: () => ({ lean: async () => [{ _id: "c".repeat(24), status: "synced", resource: "booking_chain", entity_model: "BookedLead", entity_id: "b".repeat(24) }] }) }) }),
  });
  const app = express();
  app.use(saveSheetSyncReceiptMiddleware);
  app.post("/api/v1/save", async (_req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    recordSaveSheetSyncJob(ref("a"));
    return res.status(201).json({ ok: true, data: { id: 1 } });
  });
  app.post("/api/v1/retried", async (_req, res) => {
    const beginAttempt = saveSheetSyncAttemptGuard();
    beginAttempt();
    recordSaveSheetSyncJob(ref("a")); // aborted attempt: never committed
    beginAttempt();
    return res.json({ ok: true, data: {} });
  });
  app.post("/api/v1/replay", async (_req, res) => {
    recordSaveSheetSyncReplay([{ model: "BookedLead", id: "b".repeat(24) }, { model: "Customer", id: "d".repeat(24) }]);
    return res.json({ ok: true, data: {} });
  });
  app.post("/api/v1/granot-replay", (_req, res) => res.json({ ok: true, data: { replayed: true } }));
  app.post("/api/v1/refused", async (_req, res) => {
    recordSaveSheetSyncJob(ref("a"));
    return res.status(409).json({ ok: false, error: "no" });
  });
  app.delete("/api/v1/gone", (_req, res) => res.status(204).send());
  const server = app.listen(0);
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, path: string, signed = true) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: signed ? { "x-vantage-admin-user-id": "u1" } : {} });
    const text = await response.text();
    return [response.status, text ? (JSON.parse(text) as Record<string, unknown>).sheet_sync : "empty"];
  };
  try {
    const cases: Array<[method: string, path: string, signed: boolean, expected: [number, unknown]]> = [
      ["POST", "/api/v1/save", true, [201, { mode: "queued", jobs: [ref("a")] }]],
      ["POST", "/api/v1/save", false, [201, undefined]],
      ["POST", "/api/v1/retried", true, [200, { mode: "queued", jobs: [] }]],
      ["POST", "/api/v1/replay", true, [200, { mode: "queued", jobs: [{ ...ref("c"), replayed: true }] }]],
      ["POST", "/api/v1/granot-replay", true, [200, { mode: "queued", jobs: [], replayed: true }]],
      ["POST", "/api/v1/refused", true, [409, undefined]],
      ["DELETE", "/api/v1/gone", true, [204, "empty"]],
    ];
    for (const [method, path, signed, expected] of cases) {
      assert.deepEqual(await call(method, path, signed), expected, `${method} ${path} signed=${signed}`);
    }
  } finally {
    server.close();
    (SheetSyncJob as any).find = originalFind;
  }
});
