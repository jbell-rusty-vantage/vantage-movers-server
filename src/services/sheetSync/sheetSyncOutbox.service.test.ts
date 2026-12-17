import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import mongoose from "mongoose";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import {
  enqueueSheetSyncJob,
  enqueueSheetSyncTombstone,
} from "./sheetSyncOutbox.service";
import { persistSheetSyncIntent } from "./sheetSyncCoordinator";
import { collectSaveSheetSyncJobs } from "./saveSheetSyncCollector";
import { withSaveSheetSync } from "./saveSheetSyncReceipt";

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

test("withSaveSheetSync adds the jobs only to a successful envelope and flags an unnamed replay", () => {
  process.env.SHEET_SYNC_MODE = "queued";
  const ref = { job_id: "a".repeat(24), resource: "booking_chain" as const, entity_model: "BookedLead" as const, entity_id: "b".repeat(24), coalesced: false };
  const cases: Array<[body: unknown, status: number, jobs: typeof ref[], replayed: boolean, expected: unknown]> = [
    [{ ok: true, data: { _id: "x" } }, 201, [ref], false, { mode: "queued", jobs: [ref] }],
    [{ ok: true, data: {} }, 200, [], false, { mode: "queued", jobs: [] }],
    [{ ok: true, data: { replayed: true } }, 200, [], false, { mode: "queued", jobs: [], replayed: true }],
    [{ ok: true, data: {} }, 200, [], true, { mode: "queued", jobs: [], replayed: true }],
    [{ ok: false, error: "no" }, 409, [ref], false, undefined],
    [{ ok: true, data: {} }, 409, [ref], false, undefined],
  ];
  for (const [body, status, jobs, replayed, expected] of cases) {
    const answer = withSaveSheetSync(body, status, jobs, replayed) as Record<string, unknown>;
    assert.deepEqual(answer.sheet_sync, expected);
  }
});
