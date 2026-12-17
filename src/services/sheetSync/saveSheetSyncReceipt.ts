import type { NextFunction, Request, Response } from "express";
import {
  getSheetSyncMode,
  SHEET_SYNC_ENTITY_MODELS,
  type SheetSyncEntityModel,
  type SheetSyncResource,
} from "../../config/domain";
import { logger } from "../../logger";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import { ADMIN_PROXY_HEADER_NAMES } from "../operationsRegistry/trustedActorCanonical";
import { startSaveSheetSyncCollector, type SaveSheetSyncJobRef, type SaveSheetSyncRecords } from "./saveSheetSyncCollector";

export type { SaveSheetSyncJobRef } from "./saveSheetSyncCollector";

/**
 * Save receipts for dashboard writes. The collector (`saveSheetSyncCollector.ts`) records the jobs a save
 * created or joined; this middleware adds them to the answer as `sheet_sync: { mode, jobs }`.
 */
const WRITE_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
const REPLAY_JOB_FIELDS = { _id: 1, status: 1, resource: 1, entity_model: 1, entity_id: 1 } as const;
const ACTIVE_STATUSES = new Set(["pending", "retrying", "processing"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function answerIsReplay(data: unknown): boolean {
  return isRecord(data) && (data.replayed === true || data.outcome === "already_applied" || data.outcome === "already_satisfied");
}

/**
 * The jobs a replayed save's original write queued: for each sheet-tracked record the command touched,
 * its still-active job if any (a later save may have joined it), else its most recently updated one.
 * A retired or missing job is normal and simply leaves the list shorter.
 */
export async function replayedSaveSheetSyncJobs(
  refs: readonly { model: string; id: string }[],
): Promise<SaveSheetSyncJobRef[]> {
  const records = refs.filter((ref): ref is { model: SheetSyncEntityModel; id: string } =>
    (SHEET_SYNC_ENTITY_MODELS as readonly string[]).includes(ref.model));
  const found = await Promise.all(records.slice(0, 10).map(async (ref) => {
    const jobs = await SheetSyncJob.find({ entity_model: ref.model, entity_id: ref.id.toLowerCase() })
      .sort({ updatedAt: -1, _id: -1 })
      .limit(10)
      .select(REPLAY_JOB_FIELDS)
      .lean<Array<{ _id: { toString(): string }; status: string; resource: SheetSyncResource; entity_model: SheetSyncEntityModel; entity_id: string }>>();
    const job = jobs.find((entry) => ACTIVE_STATUSES.has(entry.status)) ?? jobs[0];
    return job
      ? { job_id: job._id.toString(), resource: job.resource, entity_model: job.entity_model, entity_id: job.entity_id, coalesced: false, replayed: true as const }
      : null;
  }));
  return found.filter((job): job is NonNullable<typeof job> => job !== null);
}

/**
 * The envelope with `sheet_sync` added, or unchanged when it is not a successful JSON envelope. A replay
 * whose original jobs could not be named says so (`replayed: true`), so the receipt falls back to the
 * record's own sheet status instead of reading "no sheet change".
 */
export function withSaveSheetSync(
  body: unknown,
  statusCode: number,
  jobs: SaveSheetSyncJobRef[],
  replayedCommand = false,
): unknown {
  if (statusCode >= 300 || !isRecord(body) || body.ok !== true || "sheet_sync" in body) return body;
  const unnamedReplay = jobs.length === 0 && (replayedCommand || answerIsReplay(body.data));
  return { ...body, sheet_sync: { mode: getSheetSyncMode(), jobs, ...(unnamedReplay ? { replayed: true } : {}) } };
}

/**
 * Express middleware for signed dashboard writes (the Admin proxy signs every forwarded request).
 * Header presence only selects which answers carry the receipt field; it authorizes nothing.
 */
export function saveSheetSyncReceiptMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!WRITE_METHODS.has(req.method) || !req.path.startsWith("/api/v1/") || !req.header(ADMIN_PROXY_HEADER_NAMES.userId)) {
    next();
    return;
  }
  startSaveSheetSyncCollector((read) => {
    answerWithSaveSheetSync(res, read);
    next();
  });
}

/** Wraps `res.json` so a successful envelope carries the jobs the save recorded. */
function answerWithSaveSheetSync(res: Response, read: () => SaveSheetSyncRecords): void {
  const send = res.json.bind(res);
  res.json = ((body: unknown) => {
    const statusCode = res.statusCode;
    const store = read();
    const jobs = store.jobs;
    const lookUpReplay = jobs.length === 0 && store.replayRefs.length > 0 && statusCode < 300 && isRecord(body) && body.ok === true;
    if (!lookUpReplay) return send(withSaveSheetSync(body, statusCode, jobs));
    // The answer waits for one bounded read. It must never throw out of the chain: by then the handler
    // may have answered some other way (headers sent), and an unhandled rejection would end the process.
    void replayedSaveSheetSyncJobs(store.replayRefs)
      .catch((error: unknown) => {
        logger.warn({ err: error, msg: "sheet_sync.save_receipt.replay_lookup_failed" });
        return [];
      })
      .then((found) => {
        if (!res.headersSent) send(withSaveSheetSync(body, statusCode, found, true));
      })
      .catch((error: unknown) => {
        logger.error({ err: error, msg: "sheet_sync.save_receipt.send_failed" });
        // Answer without the receipt rather than leave the request hanging.
        try {
          if (!res.headersSent) send(body);
        } catch (sendError) {
          logger.error({ err: sendError, msg: "sheet_sync.save_receipt.fallback_send_failed" });
        }
      });
    return res;
  }) as Response["json"];
}
