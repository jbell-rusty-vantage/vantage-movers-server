import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import mongoose, { Types } from 'mongoose';
import { connectMongo } from '../../db';
import { GranotAutomationRun } from '../../models/GranotAutomationRun';
import { computeChecksum } from '../durableWork';
import type { ApplyAutomationActionInput, GranotAutomationActionReceipt } from '../granotLifecycle/automationApply';
import { checkDueEstimatesCoverage, createEstimatesSchedule, runGranotWorker, scheduledEstimatesRunId } from './runWorkflow';
import { SheetSyncLease } from '../../models/SheetSyncLease';
import { GranotEstimatesScheduleSlot } from '../../models/GranotEstimatesScheduleSlot';
import { GranotRequestTimeout, openGranotAuthenticatedSession } from './index';
import { GranotTimeoutRecoveryError } from './errors';
import { prepareClosedRun } from '../granotHistory/prepareClosedRun';
import { checkClosedOperation, packClosedRun, unpackClosedRun } from '../granotHistory/closedAutomationRun';
import { digest } from '../granotHistory/archiveCodec';
import { hashCredentialRedactedPayload } from '../granotLifecycle/receiptEvidence';

const actor = { actor_type: "system", actor_id: "granot-estimates-in-process-cron", actor_label: "Synthetic", actor_role: "system", request_id: "fixture", origin: "vantage_admin" } as const;
async function ready(t: { skip: (reason: string) => void }) {
  if (process.env.GRANOT_LIFECYCLE_REPLICA_TESTS !== 'true') { t.skip('Disposable replica proof is opt-in'); return false; }
  assert.equal(process.env.TEST_MODE, 'true');
  assert.match(process.env.MONGO_URI ?? '', /^mongodb:\/\/127\.0\.0\.1:/);
  await connectMongo();
  assert.match(mongoose.connection.name, /^testvantagemovers(?:_[a-z0-9]+)?$/i);
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  assert.equal(hello.setName, 'capacityp1');
  assert.ok(Array.isArray(hello.hosts) && hello.hosts.length > 0);
  for (const host of [...hello.hosts, ...(hello.passives ?? []), ...(hello.arbiters ?? [])]) assert.match(String(host), /^(127\.0\.0\.1|localhost):\d+$/);
  return true;
}
function planFor(id: Types.ObjectId, actionIds = ['row-1']) {
  return { kind: 'estimates_in_process' as const, schema_version: 2, counters: { update: actionIds.length }, actions: actionIds.map(action_id => ({ action_id, classification: 'update', collection_captured_at: '2026-10-01T00:00:00.000Z', lifecycle_apply: {
    operation_id: `${id}:${action_id}`, operation_kind: 'lead_snapshot_apply' as const, granot_statement: { priority: '0', job_no: 'SYNTHETIC-W5' },
  } })) };
}
async function seed(id: Types.ObjectId, expiresAt = new Date(Date.now() + 3600000), actionIds = ['row-1']) {
  const plan = planFor(id, actionIds);
  const checksum = computeChecksum({ checksum_version: 1, artifact_kind: 'ingestion_plan', schema_version: 1, payload: plan });
  await GranotAutomationRun.create({ _id: id, operation: 'estimates_in_process', workflow: 'apply', status: 'applying', request_snapshot: { auto_apply: true, scheduled_slot_key: String(id) }, initiator: actor,
    plan_snapshot: plan, plan_checksum: checksum, plan_locked_at: new Date('2026-10-01'), approval: { selected_action_ids: actionIds, plan_checksum: checksum, approved_by: actor, approved_at: new Date('2026-10-01') },
    expires_at: expiresAt, purge_at: new Date(Date.now() + 86400000), last_attempt_at: new Date(0) });
  return checksum;
}
after(async () => { await mongoose.disconnect(); });

test('a provider timeout acknowledges only a saved retry with a confirmed wake-up', async t => {
  if (!(await ready(t))) return;
  const id = new Types.ObjectId();
  await seed(id);
  await GranotAutomationRun.updateOne({ _id: id }, { $set: { status: 'queued' } });
  const planRun = async () => {
    await openGranotAuthenticatedSession({
      networkUsername: 'fixture', networkPassword: 'fixture', username: 'fixture', password: 'fixture',
    }, { fetch: async () => { throw new DOMException('synthetic timeout', 'TimeoutError'); } });
    throw new Error('expected a timeout');
  };
  let publications = 0;
  try {
    for (const published of [true, false]) {
      const work = runGranotWorker({ planRun, publishWakeup: async (runId, reason) => {
        publications++;
        assert.equal(runId, String(id));
        assert.equal(reason, 'retry');
        const durable = await GranotAutomationRun.findById(id).lean().orFail();
        assert.equal(durable.status, 'queued');
        assert.equal(durable.lease_owner, null);
        assert.equal(durable.attempt_count, publications);
        return published;
      } });
      if (published) assert.equal((await work).status, 'retry_scheduled');
      else await assert.rejects(work, /retry could not be queued/);
    }
    await assert.rejects(runGranotWorker({ planRun,
      publishWakeup: async () => assert.fail('exhausted retries cannot publish'),
    }), GranotRequestTimeout);
    assert.equal(publications, 2);
    assert.equal((await GranotAutomationRun.findById(id).lean().orFail()).status, 'failed');

    await GranotAutomationRun.updateOne({ _id: id }, { $set: { status: 'queued', attempt_count: 0 } });
    await assert.rejects(runGranotWorker({
      planRun: async () => {
        await GranotAutomationRun.updateOne({ _id: id }, { $set: { lease_owner: 'another-worker' } });
        throw new GranotRequestTimeout();
      },
      publishWakeup: async () => assert.fail('a lost fence cannot confirm a retry'),
    }), GranotRequestTimeout);

    await GranotAutomationRun.updateOne({ _id: id }, { $set: { status: 'queued', attempt_count: 0 } });
    await assert.rejects(runGranotWorker({
      planRun: async (_id, lease) => {
        await SheetSyncLease.updateOne({ scope: lease.scope, lease_owner: lease.owner }, { $set: { leased_until: new Date(0) } });
        throw new GranotRequestTimeout();
      },
      publishWakeup: async () => assert.fail('a lost account lease cannot confirm a retry'),
    }), GranotTimeoutRecoveryError);
    assert.equal((await GranotAutomationRun.findById(id).lean().orFail()).status, 'queued');

    const rejected = Object.assign(new Error('synthetic credential rejection'), { code: 18 });
    await assert.rejects(runGranotWorker({
      planRun: async () => {
        t.mock.method(GranotAutomationRun, 'updateOne', () => { throw rejected; });
        throw new GranotRequestTimeout();
      },
      publishWakeup: async () => assert.fail('a failed save cannot confirm a retry'),
    }), error => error instanceof GranotTimeoutRecoveryError && error.cause === rejected);
  } finally {
    await GranotAutomationRun.deleteOne({ _id: id });
  }
});

test('collection deadline checks declared partitions across live and archived runs', async t => {
  if (!(await ready(t))) return;
  const deadline = new Date('2026-12-03T14:30:00Z'); // 09:30 New York, 90 minutes after opening.
  const slot = '12/03/2026:8';
  const windows = [{ from: '12/01/2026', to: '12/01/2026' }, { from: '12/02/2026', to: '12/02/2026' }];
  const ids = windows.map(w => scheduledEstimatesRunId(`${slot}:${w.from}:${w.to}`));
  const archived = mongoose.connection.db!.collection('granot_completed_estimate_windows');
  const input = { slotKey: slot, lane: 'all' as const, dateWindow: windows[0]!, windows, initiator: actor };
  try {
    assert.deepEqual(await checkDueEstimatesCoverage(new Date(+deadline - 1)), []);
    assert.deepEqual(await checkDueEstimatesCoverage(deadline), [{ slot, lane: 'all', expected: null, collected: 0 }]);
    await createEstimatesSchedule(input);
    await archived.insertOne({ _id: ids[0], collection_summary: { coverage: { complete: true } } });
    assert.deepEqual(await checkDueEstimatesCoverage(deadline), [{ slot, lane: 'all', expected: 2, collected: 1 }]);
    await seed(ids[1]!);
    await GranotAutomationRun.updateOne({ _id: ids[1] }, { $set: {
      collection_summary: { coverage: { complete: true }, held_rows: 1 },
    } });
    assert.deepEqual(await checkDueEstimatesCoverage(deadline), []);
    await createEstimatesSchedule({ ...input, alsoPoolRefresh: true });
    assert.deepEqual(await checkDueEstimatesCoverage(deadline), [
      { slot: slot + ':pool_refresh', lane: 'pool_refresh', expected: 2, collected: 0 },
      { slot: '12/03/2026:6:pool_discovery', lane: 'pool_discovery', expected: null, collected: 0 },
    ]);
  } finally {
    await archived.deleteOne({ _id: ids[0] });
    await GranotAutomationRun.deleteOne({ _id: ids[1] });
    await GranotEstimatesScheduleSlot.deleteMany({ _id: { $in: [slot, slot + ':pool_refresh'] } });
  }
});

test('worker crash after canonical action but before run result replays the exact identity and checksum', async t => {
  if (!(await ready(t))) return;
  const id = new Types.ObjectId(), receiptId = new Types.ObjectId().toHexString();
  const checksum = await seed(id);
  const effects = mongoose.connection.db!.collection<{ _id: string; receipt: string }>('w5_synthetic_action_ledger');
  let calls = 0;
  const applyAction = async (input: ApplyAutomationActionInput): Promise<GranotAutomationActionReceipt> => {
    calls++;
    assert.equal(input.lifecycle_apply.operation_id, `${id}:row-1`);
    await effects.updateOne({ _id: input.lifecycle_apply.operation_id }, { $setOnInsert: { receipt: receiptId } }, { upsert: true });
    if (calls === 1) {
      // A worker that loses its run ownership cannot checkpoint or mark failure.
      await GranotAutomationRun.updateOne({ _id: id }, { $inc: { lease_epoch: 1 } });
    }
    return { action_id: input.action_id, lifecycle_receipt_id: receiptId, outcome: 'already_current', applied_at: new Date() };
  };
  try {
    await assert.rejects(runGranotWorker({ applyAction, refreshOutreach: async () => 'enqueued' }), /fenced lease/);
    const interrupted = await GranotAutomationRun.findById(id).lean();
    assert.equal(interrupted?.status, 'applying');
    assert.equal(interrupted?.receipts.length, 0);
    await GranotAutomationRun.updateOne({ _id: id }, { $set: { leased_until: new Date(0) } });
    const resumed = await runGranotWorker({ applyAction, refreshOutreach: async () => 'enqueued' });
    assert.equal(resumed.status, 'completed');
    assert.ok(resumed.timing?.apply);
    assert.equal(resumed.timing.claimed_status, 'applying');
    assert.equal(resumed.timing.claim_document_bson_bytes, 43);
    assert.ok(resumed.timing.claim_ms > 0);
    assert.equal(resumed.timing.planning_ms, 0);
    assert.equal(resumed.timing.apply.processed_actions, 1);
    assert.ok(resumed.timing.apply.elapsed_ms >= resumed.timing.apply.lifecycle_ms + resumed.timing.apply.outreach_ms);
    assert.equal(await effects.countDocuments({ _id: `${id}:row-1` }), 1);
    const final = await GranotAutomationRun.findById(id).lean();
    assert.equal(calls, 2);
    assert.equal(final?.plan_checksum, checksum);
    assert.deepEqual(final?.approval, interrupted?.approval);
    assert.equal(final?.receipts.length, 1);
    assert.equal(final?.receipts[0].lifecycle_receipt_id, receiptId);
  } finally {
    await GranotAutomationRun.deleteOne({ _id: id });
    await effects.deleteOne({ _id: `${id}:row-1` });
  }
});

test('an in-flight batch preserves its first receipt and refuses a new action at the original expiry', async t => {
  if (!(await ready(t))) return;
  const id = new Types.ObjectId();
  const actionIds = ['row-1', 'row-2'];
  const expiresAt = new Date(Date.now() + 3_000);
  const checksum = await seed(id, expiresAt, actionIds);
  const sealed = await GranotAutomationRun.findById(id).lean().orFail();
  const operations: string[] = [];
  const receiptId = new Types.ObjectId().toHexString();
  try {
    await assert.rejects(runGranotWorker({
      applyAction: async input => {
        operations.push(input.lifecycle_apply.operation_id);
        return { action_id: input.action_id, lifecycle_receipt_id: receiptId, outcome: 'applied', applied_at: new Date() };
      },
      refreshOutreach: async () => {
        // The already-applied action is completing when the approved window closes.
        await new Promise(resolve => setTimeout(resolve, Math.max(0, +expiresAt - Date.now()) + 10));
        return 'enqueued';
      },
    }), /expired/i);
    const stopped = await GranotAutomationRun.findById(id).lean().orFail();
    assert.equal(stopped.status, 'failed');
    assert.deepEqual(operations, [`${id}:row-1`]);
    assert.deepEqual(stopped.receipts.map(r => [r.action_id, r.lifecycle_receipt_id]), [['row-1', receiptId]]);
    assert.deepEqual(stopped.approval, sealed.approval);
    assert.deepEqual(stopped.plan_snapshot, sealed.plan_snapshot);
    assert.equal(stopped.plan_checksum, checksum);
    assert.equal(+stopped.expires_at, +expiresAt);
    assert.deepEqual(stopped.purge_at, sealed.purge_at);
    assert.equal((await runGranotWorker()).claimed, false);
  } finally {
    await GranotAutomationRun.deleteOne({ _id: id });
  }
});

test('legacy closed-run reconstruction requires absent run, mature complete evidence and exact replay hash', async t => {
  if (!(await ready(t))) return;
  const id = new Types.ObjectId(), receipt = new Types.ObjectId(), observation = new Types.ObjectId(), decision = new Types.ObjectId();
  const db = mongoose.connection.db!, item = planFor(id).actions[0]!.lifecycle_apply;
  const receipts = db.collection('granot_webhook_receipts'), observations = db.collection('granot_observations'), decisions = db.collection('synchronization_decisions');
  const mature = new Date(Date.now() - 9 * 86400000), cutoff = new Date(Date.now() - 8 * 86400000);
  await receipts.createIndex({ observation_channel: 1, channel_operation_id: 1 }, { name: 'granot_observation_receipt_channel_operation_id_unique', unique: true, partialFilterExpression: { channel_operation_id: { $type: 'string' } } });
  await seed(id);
  try {
    await receipts.insertOne({ _id: receipt, observation_channel: 'granot_http_automation', channel_operation_id: item.operation_id, channel_operation_kind: item.operation_kind, payload_sha256: hashCredentialRedactedPayload(item).payload_sha256,
      processing: { state: 'completed', completed_at: mature, latest_decision_id: decision } });
    await observations.insertOne({ _id: observation, receipt_id: receipt });
    await decisions.insertOne({ _id: decision, observation_id: observation, outcome: 'already_current', decided_at: mature, effects: [] });
    assert.equal((await prepareClosedRun(db, String(id), cutoff)).reason, 'run_still_present');
    await GranotAutomationRun.deleteOne({ _id: id });
    const prepared = await prepareClosedRun(db, String(id), cutoff);
    assert.equal(prepared.reason, 'ready');
    if (prepared.reason !== 'ready') throw new Error('Expected complete closure');
    const index = { _id: String(id), hash: digest(prepared.bytes), count: prepared.count, closed_at: new Date() };
    const reconstructed = unpackClosedRun(index, prepared.bytes);
    assert.equal(checkClosedOperation(reconstructed, item).result.decision_id, String(decision));
    assert.deepEqual(packClosedRun(String(id), reconstructed), prepared.bytes);
    assert.throws(() => checkClosedOperation(reconstructed, { ...item, granot_statement: { ...item.granot_statement, priority: '5' } }), /different|conflict|operation/i);
    await receipts.updateOne({ _id: receipt }, { $set: { 'processing.state': 'claimed' } });
    assert.equal((await prepareClosedRun(db, String(id), cutoff)).reason, 'unfinished_or_recent');
  } finally {
    await GranotAutomationRun.deleteOne({ _id: id });
    await receipts.deleteOne({ _id: receipt }); await observations.deleteOne({ _id: observation }); await decisions.deleteOne({ _id: decision });
  }
});
