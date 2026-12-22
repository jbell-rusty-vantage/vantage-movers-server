/**
 * The Compare run (B7b): read the Owner workbook, Vantage and Granot facts, classify, and store the
 * result. It never writes a booking or the Owner's sheet.
 *
 * Storage: the full result is one sealed GCS object (30 days); MongoDB keeps one overwritten
 * `booking_compare_state` document with the counts and the locator. There is no per-run history.
 * A failed run records its error and leaves the last good result in place.
 *
 * Runtime switch (Mongo, never an env var): `booking_compare_control` `{ _id: "run", enabled_at }`.
 * Without `enabled_at` nothing runs. `pnpm compare:booking enable` sets it once the bucket rule exists.
 * `conflicts_enabled_at` on the same document lets a run also reconcile `booking_conflicts` (B8a).
 */
import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { Db } from "mongodb";
import { getOwnerBookedDealsSheetId } from "../../config/domain";
import { floridaCalendarDateInputValue } from "../../utils/easternTime";
import { bookingCompareObjectName, openObjectStore, sha256Hex, type ObjectStore } from "../cloudStorage";
import { classifyBookingCompare, type CompareResult } from "./classify";
import { reconcileBookingConflicts } from "./conflictStore";
import type { ConflictPlanCounts } from "./conflicts";
import { buildCompareInputs, loadCompareRecords } from "./loadInputs";
import { OwnerWorkbookError, readOwnerWorkbook, type OwnerWorkbook } from "./ownerWorkbook";

export const BOOKING_COMPARE_STATE_COLLECTION = "booking_compare_state";
export const BOOKING_COMPARE_STATE_ID = "latest";
export const BOOKING_COMPARE_CONTROL_COLLECTION = "booking_compare_control";
export const BOOKING_COMPARE_CONTROL_ID = "run";
export const BOOKING_COMPARE_NAMESPACE = "booking-compare" as const;

/** Vantage's booking record starts here; from `currentFrom` a missing booking is a miss, not a backfill gap. */
export const COMPARE_WINDOW = { from: "2026-04-30", currentFrom: "2026-09-01" } as const;
/** Longer than the 800 s function limit, so only a killed run ever leaves a lease to expire. */
const LEASE_MS = 15 * 60_000;
/** At most one run per 2 minutes, whoever asks. */
export const MIN_INTERVAL_MS = 2 * 60_000;
/** The state document keeps the first few unreadable cells; the result object keeps all of them. */
const ISSUES_IN_STATE = 20;

export type CompareTrigger = "cron" | "refresh" | "operator";
export type CompareCounts = {
  jobs: number;
  exact: number;
  by_status: Record<string, number>;
  by_severity: Record<string, number>;
  /** `kind:detail` → jobs carrying that flag. */
  by_flag: Record<string, number>;
  /** Sum of `amount_at_stake` over the jobs whose worst flag is `money`. */
  money_at_stake: number;
};
export type CompareInputsSummary = {
  owner_sheet_id: string;
  owner_rows: OwnerWorkbook["rows_per_tab"];
  owner_cell_issues: number;
  bookings: number;
  cancellations: number;
  granot_jobs: number;
};
export type CompareAttempt = {
  run_id: string;
  trigger: CompareTrigger;
  started_at: Date;
  finished_at: Date | null;
  status: "running" | "succeeded" | "failed" | "not_connected";
  error: { code: string; message: string } | null;
};
export type CompareStoredResult = {
  run_id: string;
  finished_at: Date;
  window: { from: string; currentFrom: string };
  inputs: CompareInputsSummary;
  counts: CompareCounts;
  owner_cell_issues: OwnerWorkbook["issues"];
  locator: { name: string; generation: string; sha256: string; size: number };
  /** What the run did to `booking_conflicts`; null while conflicts are switched off. */
  conflicts?: ConflictPlanCounts | null;
};
export type CompareState = {
  _id: string;
  lease_until: Date | null;
  attempt: CompareAttempt;
  /** The last run that succeeded; a later failure does not remove it. */
  result?: CompareStoredResult;
};

export type CompareRunOutcome =
  | { status: "disabled" | "lease_held" | "too_soon" }
  | { status: "not_connected"; run_id: string }
  | { status: "succeeded"; run_id: string; result: CompareStoredResult };

export function summarizeCompare(results: CompareResult[]): CompareCounts {
  const tally = (keys: string[]) => {
    const out: Record<string, number> = {};
    for (const key of keys) out[key] = (out[key] ?? 0) + 1;
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
  };
  const atStake = results.filter((r) => r.severity === "money").reduce((sum, r) => sum + r.amount_at_stake, 0);
  return {
    jobs: results.length,
    exact: results.filter((r) => r.status === "exact").length,
    by_status: tally(results.map((r) => r.status)),
    by_severity: tally(results.map((r) => r.severity ?? "none")),
    // `outlier_amount_row_<n>` carries a row number; count those under one key.
    by_flag: tally(results.flatMap((r) => [...new Set(r.flags.map((f) => `${f.kind}:${f.detail.replace(/_row_\d+$/, "")}`))])),
    money_at_stake: Math.round(atStake * 100) / 100,
  };
}

export type ComputedCompare = { inputs: CompareInputsSummary; counts: CompareCounts; issues: OwnerWorkbook["issues"]; results: CompareResult[] };

/** Read-only: the whole comparison without storing anything. The run and the operator dry run share it. */
export async function computeBookingCompare(
  ownerSheetId: string,
  deps: { readWorkbook?: typeof readOwnerWorkbook; loadRecords?: typeof loadCompareRecords } = {},
): Promise<ComputedCompare> {
  const [workbook, records] = await Promise.all([
    (deps.readWorkbook ?? readOwnerWorkbook)(ownerSheetId),
    (deps.loadRecords ?? loadCompareRecords)(),
  ]);
  const { vantage, granot, sourceKey, agentKey } = buildCompareInputs(records);
  const results = classifyBookingCompare({ owner: workbook.rows, vantage, granot }, { ...COMPARE_WINDOW, sourceKey, agentKey });
  return {
    inputs: {
      owner_sheet_id: ownerSheetId, owner_rows: workbook.rows_per_tab, owner_cell_issues: workbook.issues.length,
      bookings: vantage.length, cancellations: records.cancellations.length, granot_jobs: granot.length,
    },
    counts: summarizeCompare(results),
    issues: workbook.issues,
    results,
  };
}

export type CompareStateStore = {
  switches(): Promise<{ run: boolean; conflicts: boolean }>;
  read(): Promise<CompareState | null>;
  /** Claims the lease and records the attempt, or answers false when a run is active or started too recently. */
  acquire(attempt: CompareAttempt, leaseUntil: Date): Promise<boolean>;
  /** Ends the attempt that still owns the document. A run that lost its lease writes nothing. */
  finish(runId: string, attempt: Pick<CompareAttempt, "finished_at" | "status" | "error">, result?: CompareStoredResult): Promise<boolean>;
};

export function mongoCompareStateStore(db: Db): CompareStateStore {
  const state = db.collection<CompareState>(BOOKING_COMPARE_STATE_COLLECTION);
  return {
    async switches() {
      const row = await db.collection<{ _id: string; enabled_at?: unknown; conflicts_enabled_at?: unknown }>(BOOKING_COMPARE_CONTROL_COLLECTION)
        .findOne({ _id: BOOKING_COMPARE_CONTROL_ID });
      return { run: row?.enabled_at instanceof Date, conflicts: row?.conflicts_enabled_at instanceof Date };
    },
    read: () => state.findOne({ _id: BOOKING_COMPARE_STATE_ID }),
    async acquire(attempt, leaseUntil) {
      const now = attempt.started_at;
      try {
        await state.updateOne(
          {
            _id: BOOKING_COMPARE_STATE_ID,
            $and: [
              { $or: [{ lease_until: null }, { lease_until: { $lte: now } }] },
              { "attempt.started_at": { $lte: new Date(+now - MIN_INTERVAL_MS) } },
            ],
          },
          { $set: { attempt, lease_until: leaseUntil } },
          { upsert: true },
        );
        return true;
      } catch (error) {
        // The document exists but did not match, so the upsert collided on `_id`: someone else holds it.
        if ((error as { code?: unknown } | null)?.code === 11000) return false;
        throw error;
      }
    },
    async finish(runId, attempt, result) {
      const { matchedCount } = await state.updateOne(
        { _id: BOOKING_COMPARE_STATE_ID, "attempt.run_id": runId },
        {
          $set: {
            lease_until: null, "attempt.finished_at": attempt.finished_at, "attempt.status": attempt.status,
            "attempt.error": attempt.error, ...(result ? { result } : {}),
          },
        },
      );
      return matchedCount === 1;
    },
  };
}

export type CompareRunDeps = {
  state?: CompareStateStore;
  sheetId?: () => string | undefined;
  compute?: (ownerSheetId: string) => Promise<ComputedCompare>;
  /** Opens the result store. The default also checks the 30-day bucket rule and refuses without it. */
  openStore?: () => Promise<Pick<ObjectStore, "prefix" | "put">>;
  reconcile?: (results: CompareResult[], run: { run_id: string; at: Date }) => Promise<ConflictPlanCounts>;
  now?: () => Date;
};

export async function runBookingCompare(db: Db, trigger: CompareTrigger, deps: CompareRunDeps = {}): Promise<CompareRunOutcome> {
  const state = deps.state ?? mongoCompareStateStore(db);
  const now = deps.now ?? (() => new Date());
  const switches = await state.switches();
  if (!switches.run) return { status: "disabled" };

  const startedAt = now();
  const runId = randomUUID();
  const attempt: CompareAttempt = { run_id: runId, trigger, started_at: startedAt, finished_at: null, status: "running", error: null };
  if (!(await state.acquire(attempt, new Date(+startedAt + LEASE_MS)))) {
    const lease = (await state.read())?.lease_until;
    return { status: lease && lease > startedAt ? "lease_held" : "too_soon" };
  }

  try {
    const sheetId = (deps.sheetId ?? getOwnerBookedDealsSheetId)();
    if (!sheetId) {
      await state.finish(runId, { finished_at: now(), status: "not_connected", error: null });
      return { status: "not_connected", run_id: runId };
    }
    const store = await (deps.openStore ?? (async () => (await openObjectStore(db, BOOKING_COMPARE_NAMESPACE, { capability: "release" })).store))();
    const computed = await (deps.compute ?? computeBookingCompare)(sheetId);
    const finishedAt = now();
    const bytes = gzipSync(JSON.stringify({
      version: 1, run_id: runId, generated_at: finishedAt.toISOString(), window: COMPARE_WINDOW,
      inputs: computed.inputs, counts: computed.counts, owner_cell_issues: computed.issues, results: computed.results,
    }));
    const stored = await store.put({
      name: bookingCompareObjectName(store.prefix, db.databaseName, floridaCalendarDateInputValue(finishedAt), sha256Hex(bytes)),
      bytes, contentType: "application/gzip", customTime: finishedAt,
    });
    // Inside the lease, so two runs never reconcile at once. A failure here fails the run; the pass is safe to repeat.
    const conflicts = switches.conflicts
      ? await (deps.reconcile ?? ((results, run) => reconcileBookingConflicts(db, results, run)))(computed.results, { run_id: runId, at: finishedAt })
      : null;
    const result: CompareStoredResult = {
      run_id: runId, finished_at: finishedAt, window: COMPARE_WINDOW, inputs: computed.inputs, counts: computed.counts,
      owner_cell_issues: computed.issues.slice(0, ISSUES_IN_STATE),
      locator: { name: stored.name, generation: stored.generation, sha256: stored.sha256, size: stored.size },
      conflicts,
    };
    if (!(await state.finish(runId, { finished_at: finishedAt, status: "succeeded", error: null }, result))) {
      throw new Error("Booking Compare lost its lease before it could record the result");
    }
    return { status: "succeeded", run_id: runId, result };
  } catch (error) {
    // Only the workbook reader's messages are written to be shown; anything else stays in the logs.
    const known = error instanceof OwnerWorkbookError;
    await state.finish(runId, {
      finished_at: now(), status: "failed",
      error: { code: known ? error.code : "internal", message: known ? error.message : "The run failed; see the server log for this run." },
    }).catch(() => false);
    throw error;
  }
}

export type CompareOverview = {
  enabled: boolean;
  conflicts_enabled: boolean;
  owner_sheet_connected: boolean;
  running: boolean;
  attempt: CompareAttempt | null;
  result: CompareStoredResult | null;
};

export async function readBookingCompareOverview(db: Db, deps: Pick<CompareRunDeps, "state" | "sheetId" | "now"> = {}): Promise<CompareOverview> {
  const state = deps.state ?? mongoCompareStateStore(db);
  const [switches, row] = await Promise.all([state.switches(), state.read()]);
  return {
    enabled: switches.run,
    conflicts_enabled: switches.conflicts,
    owner_sheet_connected: Boolean((deps.sheetId ?? getOwnerBookedDealsSheetId)()),
    running: Boolean(row?.lease_until && row.lease_until > (deps.now ?? (() => new Date()))()),
    attempt: row?.attempt ?? null,
    result: row?.result ?? null,
  };
}
