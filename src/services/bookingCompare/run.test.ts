import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import type { Db } from "mongodb";
import { createFakeBucket, openObjectStore } from "../cloudStorage";
import { classifyBookingCompare } from "./classify";
import type { ConflictPlanCounts } from "./conflicts";
import { OwnerWorkbookError } from "./ownerWorkbook";
import { MIN_INTERVAL_MS, runBookingCompare, summarizeCompare, type CompareState, type CompareStateStore } from "./run";

const db = { databaseName: "vantagemovers", collection: () => ({ findOne: async () => null }) } as unknown as Db;
const rule = { action: { type: "Delete" }, condition: { daysSinceCustomTime: 30, matchesPrefix: ["compare/booking/v1/vantagemovers/"] } };

function memoryState(enabled = true) {
  const box: { enabled: boolean; conflicts: boolean; row: CompareState | null } = { enabled, conflicts: false, row: null };
  const store: CompareStateStore = {
    switches: async () => ({ run: box.enabled, conflicts: box.conflicts }),
    read: async () => box.row,
    async acquire(attempt, leaseUntil) {
      const { row } = box;
      if (row && ((row.lease_until && row.lease_until > attempt.started_at) || +row.attempt.started_at > +attempt.started_at - MIN_INTERVAL_MS)) return false;
      box.row = { ...(row ?? {}), _id: "latest", attempt, lease_until: leaseUntil };
      return true;
    },
    async finish(runId, attempt, result) {
      if (box.row?.attempt.run_id !== runId) return false;
      box.row = { ...box.row, lease_until: null, attempt: { ...box.row.attempt, ...attempt }, ...(result ? { result } : {}) };
      return true;
    },
  };
  return { box, store };
}

test("a Compare run is switched, leased, rate limited, stored once and keeps the last good result on failure", async () => {
  const { box, store } = memoryState(false);
  const bucket = createFakeBucket({ bucket: "vantage-mongodb-backups-496816" });
  let clock = Date.parse("2026-12-22T02:00:00Z"); // still Dec 21 in New York
  let sheetId: string | undefined;
  const results = classifyBookingCompare({
    owner: { booked: [{ row: 2, job: "P5000001", book_date: "2026-12-01", agent: "Rep", customer: "Pat Doe", deposit: 500, binder: 500, source: "A" }] }, vantage: [],
  }, { from: "2026-04-30", currentFrom: "2026-09-01" });
  let compute = async (id: string) => ({
    inputs: { owner_sheet_id: id, owner_rows: { booked: 1, qa: 0, auto: 0, refunds: 0 }, owner_cell_issues: 0, bookings: 0, cancellations: 0, granot_jobs: 0 },
    counts: summarizeCompare(results), issues: [], results,
  });
  const working = compute;
  const reconciled: string[] = [];
  let reconcile = async (rows: unknown[], at: { run_id: string }) => { reconciled.push(at.run_id); return { found: rows.length } as ConflictPlanCounts; };
  const run = () => runBookingCompare(db, "refresh", {
    state: store, reconcile: (rows, at) => reconcile(rows, at), sheetId: () => sheetId, compute: (id) => compute(id), now: () => new Date(clock),
    openStore: async () => (await openObjectStore(db, "booking-compare", { capability: "release", driver: bucket })).store,
  });

  assert.deepEqual(await run(), { status: "disabled" });
  assert.equal(box.row, null);
  box.enabled = true;
  assert.equal((await run()).status, "not_connected");
  assert.equal(box.row!.attempt.status, "not_connected");
  assert.deepEqual(await run(), { status: "too_soon" });

  // No 30-day bucket rule: refused before anything is written.
  sheetId = "sheet";
  clock += MIN_INTERVAL_MS;
  await assert.rejects(run(), /lifecycle rule check failed/);
  assert.deepEqual([box.row!.attempt.status, box.row!.attempt.error!.code, box.row!.lease_until], ["failed", "internal", null]);

  bucket.setLifecycle([rule]);
  clock += MIN_INTERVAL_MS;
  const outcome = await run();
  assert.equal(outcome.status, "succeeded");
  const good = box.row!.result!;
  assert.deepEqual(good.counts, { jobs: 1, exact: 0, by_status: { owner_only: 1 }, by_severity: { money: 1 }, by_flag: { "owner_only:missing": 1 }, money_at_stake: 500 });
  assert.match(good.locator.name, /^compare\/booking\/v1\/vantagemovers\/2026-12-21\/[a-f0-9]{64}\.json\.gz$/);
  const { store: reader } = await openObjectStore(db, "booking-compare", { driver: bucket });
  const stored = JSON.parse(gunzipSync(await reader.readVerified(good.locator)).toString("utf8"));
  assert.deepEqual([stored.run_id, stored.results.length, stored.results[0].key], [good.run_id, 1, "5000001"]);
  assert.ok((await reader.stat(good.locator.name))!.recoveryClockStartedAt, "sealed: the bucket deletes it after 30 days");
  assert.deepEqual([good.conflicts, reconciled], [null, []], "conflicts have their own switch");

  clock += MIN_INTERVAL_MS;
  compute = async () => { throw new OwnerWorkbookError("column_missing", 'Owner workbook tab "Refunds": column "Status" is missing'); };
  await assert.rejects(run(), /column "Status" is missing/);
  assert.equal(box.row!.attempt.error!.code, "column_missing");
  assert.equal(box.row!.result, good);
  assert.deepEqual(reconciled, []);

  box.conflicts = true;
  compute = working;
  clock += MIN_INTERVAL_MS;
  await run();
  assert.deepEqual([box.row!.result!.conflicts, reconciled], [{ found: 1 }, [box.row!.result!.run_id]]);
  const last = box.row!.result;
  reconcile = async () => { throw new Error("mongo down"); };
  clock += MIN_INTERVAL_MS;
  await assert.rejects(run(), /mongo down/);
  assert.deepEqual([box.row!.attempt.status, box.row!.result], ["failed", last]);

  clock += MIN_INTERVAL_MS;
  box.row!.lease_until = new Date(clock + 1);
  assert.deepEqual(await run(), { status: "lease_held" });
});
