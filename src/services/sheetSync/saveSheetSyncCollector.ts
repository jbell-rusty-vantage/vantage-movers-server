import { AsyncLocalStorage } from "node:async_hooks";
import type { SheetSyncEntityModel, SheetSyncResource } from "../../config/domain/sheetSync";

/**
 * Save receipts (Admin "precise sheet-sync feedback"): a dashboard write answers with the sheet jobs it
 * queued, so the receipt follows exactly those jobs instead of guessing from the record's newest job.
 *
 * The outbox enqueue functions record every job they create or join into a request-scoped collector.
 * The middleware adds one additive top-level envelope field to the successful JSON answer of a signed
 * dashboard write: `sheet_sync: { mode, jobs }`. An empty `jobs` means the save queued no sheet write.
 * Nothing is stored; the field only names existing outbox documents.
 */
export type SaveSheetSyncJobRef = {
  job_id: string;
  resource: SheetSyncResource;
  entity_model: SheetSyncEntityModel;
  entity_id: string;
  /** The save joined a job that was already pending or retrying for the same record. */
  coalesced: boolean;
  /** Looked up for a replayed command: the original save queued it, this request queued nothing. */
  replayed?: true;
};

type CollectorStore = {
  jobs: Map<string, SaveSheetSyncJobRef>;
  replayRefs: Array<{ model: string; id: string }>;
};

const collector = new AsyncLocalStorage<CollectorStore>();

/**
 * Records a job the current save created or joined. Keyed by resource and record, so when a Mongo
 * transaction retries its callback the committed attempt's job replaces the aborted attempt's.
 */
export function recordSaveSheetSyncJob(ref: SaveSheetSyncJobRef): void {
  collector.getStore()?.jobs.set(`${ref.resource}:${ref.entity_model}:${ref.entity_id}`, ref);
}

/** A replayed canonical command queues nothing; remember its records so the answer can name their jobs. */
export function recordSaveSheetSyncReplay(refs: readonly { model: string; id: string }[]): void {
  collector.getStore()?.replayRefs.push(...refs);
}

/** Runs `fn` with a fresh collector and returns what it recorded. Tests and scripts use this directly. */
export async function collectSaveSheetSyncJobs<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; jobs: SaveSheetSyncJobRef[]; replayRefs: CollectorStore["replayRefs"] }> {
  const store: CollectorStore = { jobs: new Map(), replayRefs: [] };
  const result = await collector.run(store, fn);
  return { result, jobs: [...store.jobs.values()], replayRefs: store.replayRefs };
}

export type SaveSheetSyncRecords = { jobs: SaveSheetSyncJobRef[]; replayRefs: CollectorStore["replayRefs"] };

/**
 * Runs `fn` synchronously inside a fresh collector and hands it a reader for what the collector records.
 * For request middleware: `fn` installs the reader, then calls `next()`, and the handler's async work
 * stays inside the collector.
 */
export function startSaveSheetSyncCollector(fn: (read: () => SaveSheetSyncRecords) => void): void {
  const store: CollectorStore = { jobs: new Map(), replayRefs: [] };
  collector.run(store, () => fn(() => ({ jobs: [...store.jobs.values()], replayRefs: store.replayRefs })));
}

/**
 * For a transaction whose callback may run more than once: returns `beginAttempt`, to call at the start of
 * each attempt. It puts the collector back to how it was before the first attempt, so a job recorded by an
 * aborted attempt (which never committed) is never named by the save. No-op outside a collector.
 */
export function saveSheetSyncAttemptGuard(): () => void {
  const store = collector.getStore();
  if (!store) return () => {};
  const jobs = new Map(store.jobs);
  const replayRefs = [...store.replayRefs];
  return () => {
    store.jobs = new Map(jobs);
    store.replayRefs = [...replayRefs];
  };
}
