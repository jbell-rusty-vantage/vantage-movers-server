import { z } from "zod";
import {
  SHEET_CONTAINS_MAX_IDS,
  SHEET_SYNC_ENTITY_MODELS,
  SHEET_SYNC_JOB_STATUSES,
  SHEET_SYNC_RESOURCES,
  SHEET_SYNC_RUN_STATUSES,
} from "../../config/domain";
import { objectIdSchema } from "./common";

const optionalTrimmedString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().optional(),
);

/**
 * `GET /api/v1/admin/sheet-sync/jobs` filters. All read-only; the admin surface
 * exposes the durable outbox for inspection (no mutation here).
 */
export const sheetSyncJobsQuerySchema = z
  .object({
    status: z.enum(SHEET_SYNC_JOB_STATUSES).optional(),
    resource: z.enum(SHEET_SYNC_RESOURCES).optional(),
    entity_id: optionalTrimmedString,
    job_id: objectIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(250).default(50),
    page: z.coerce.number().int().min(1).default(1),
  })
  .strip();

/**
 * `GET /api/v1/admin/sheet-sync/record-status` query: one saved record whose
 * sheet write a receipt follows (created → in process → written).
 */
export const sheetSyncRecordStatusQuerySchema = z
  .object({
    entity_model: z.enum(SHEET_SYNC_ENTITY_MODELS),
    // Outbox jobs store `entity_id` as a lowercase hex string.
    entity_id: objectIdSchema.transform((id) => id.toLowerCase()),
  })
  .strip();

/** Most jobs one save receipt follows in a single read. */
export const SHEET_SYNC_JOB_STATUS_MAX_IDS = 10;

/**
 * `GET /api/v1/admin/sheet-sync/job-status?ids=a,b` query: the jobs a save answered with
 * (`sheet_sync.jobs`), read by id for the receipt.
 */
export const sheetSyncJobStatusQuerySchema = z
  .object({
    ids: z.preprocess(
      (value) => (typeof value === "string" ? value.split(",").filter((id) => id.trim() !== "") : value),
      z.array(objectIdSchema.transform((id) => id.toLowerCase())).min(1).max(SHEET_SYNC_JOB_STATUS_MAX_IDS),
    ),
  })
  .strip();

/**
 * Canonical delete query option: `sheet_receipt=true` answers `200` with the delete's sheet jobs
 * (`sheet_sync`) instead of `204`. Anything else keeps the `204`.
 */
export const deleteSheetReceiptQuerySchema = z
  .object({ sheet_receipt: z.enum(["true", "false"]).optional() })
  .strip();

/** The Sheet queue tab's views: awaiting (pending, retrying, processing), failed, synced. */
export const SHEET_SYNC_QUEUE_VIEWS = ["awaiting", "failed", "synced", "stuck"] as const;
export type SheetSyncQueueView = (typeof SHEET_SYNC_QUEUE_VIEWS)[number];

/**
 * `GET /api/v1/admin/sheet-sync/queue` query: the read-only Sheet queue tab. Pages walk the status index, and the
 * page cap bounds how far one request skips along it.
 */
export const sheetSyncQueueQuerySchema = z
  .object({
    view: z.enum(SHEET_SYNC_QUEUE_VIEWS).default("awaiting"),
    limit: z.coerce.number().int().min(1).max(50).default(25),
    page: z.coerce.number().int().min(1).max(40).default(1),
  })
  .strip();

/** `GET /api/v1/admin/sheet-sync/runs` filters. */
export const sheetSyncRunsQuerySchema = z
  .object({
    status: z.enum(SHEET_SYNC_RUN_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    page: z.coerce.number().int().min(1).default(1),
  })
  .strip();

/**
 * `POST /api/v1/admin/sheet-sync/retry` body. Re-queues jobs either by explicit
 * ids or by a status filter (defaulting to failed). Bounded by `limit` so a
 * single retry call can never re-arm an unbounded backlog.
 */
export const sheetSyncRetrySchema = z
  .object({
    job_ids: z.array(objectIdSchema).max(500).optional(),
    statuses: z.array(z.enum(SHEET_SYNC_JOB_STATUSES)).nonempty().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strip();

/**
 * `POST /api/v1/admin/sheet-sync/contains` body. Owner-only live read of
 * Master Sheets for a bounded set of Mongo ids. Does not write or retry.
 */
export const sheetContainsSchema = z
  .object({
    entity_model: z.enum(SHEET_SYNC_ENTITY_MODELS),
    ids: z.array(objectIdSchema).min(1).max(SHEET_CONTAINS_MAX_IDS),
  })
  .strip();

export type SheetSyncJobsQuery = z.infer<typeof sheetSyncJobsQuerySchema>;
export type SheetSyncRecordStatusQuery = z.infer<typeof sheetSyncRecordStatusQuerySchema>;
export type SheetSyncRunsQuery = z.infer<typeof sheetSyncRunsQuerySchema>;
export type SheetSyncJobStatusQuery = z.infer<typeof sheetSyncJobStatusQuerySchema>;
export type SheetSyncQueueQuery = z.infer<typeof sheetSyncQueueQuerySchema>;
export type SheetSyncRetryInput = z.infer<typeof sheetSyncRetrySchema>;
export type SheetContainsInput = z.infer<typeof sheetContainsSchema>;
