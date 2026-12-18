import { STUCK_AFTER_MS } from "../systems/readers";
import mongoose from "mongoose";
import { waitUntil } from "@vercel/functions";
import { getSheetSyncMode } from "../../config/domain";
import { logger } from "../../logger";
import { SheetSyncAttempt } from "../../models/SheetSyncAttempt";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import { SheetSyncRun } from "../../models/SheetSyncRun";
import { BookedLead } from "../../models/BookedLead";
import { CallLead } from "../../models/CallLead";
import { CancelledLead } from "../../models/CancelledLead";
import { FormLead } from "../../models/FormLead";
import { runSheetSyncDrain } from "../sheetSync";
import { V1ServiceError } from "../v1ServiceError";
import { planExpectedSheetTabs, type SheetContainsRecordFlags } from "../googleSheets/expectedSheetTabs";
import { isDeleteResource, type SheetSyncEntityModel, type SheetSyncResource } from "../../config/domain";
import type {
  SheetSyncJobStatusQuery,
  SheetSyncQueueQuery,
  SheetSyncJobsQuery,
  SheetSyncRecordStatusQuery,
  SheetSyncRunsQuery,
  SheetSyncRetryInput,
} from "../../validation/v1.validation";
import { toObjectId } from "../../utils/objectId";

/**
 * Read-only admin surface plus a bounded retry control for the sheet-sync
 * outbox. Mutation is deliberately limited to re-queuing already-terminal jobs
 * (`failed`/`cancelled`) back to `pending`; there is no destructive "heal" that
 * could fight the drainer for the same rows.
 */

/** Aggregate snapshot for the admin health card. */
export async function getSheetSyncHealth() {
  const [statusCounts, oldestPending, lastRun] = await Promise.all([
    SheetSyncJob.aggregate<{ _id: string; count: number }>([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    SheetSyncJob.findOne({ status: { $in: ["pending", "retrying"] } })
      .sort({ due_at: 1 })
      .select({ due_at: 1, coalescing_key: 1, resource: 1 })
      .lean(),
    SheetSyncRun.findOne().sort({ started_at: -1 }).lean(),
  ]);

  const jobsByStatus: Record<string, number> = {};
  for (const entry of statusCounts) {
    jobsByStatus[entry._id] = entry.count;
  }

  const now = Date.now();
  const oldestPendingDueAt = oldestPending?.due_at ?? null;
  const backlogAgeMs =
    oldestPendingDueAt && oldestPendingDueAt.getTime() < now
      ? now - oldestPendingDueAt.getTime()
      : 0;

  return {
    mode: getSheetSyncMode(),
    jobs_by_status: jobsByStatus,
    pending: (jobsByStatus.pending ?? 0) + (jobsByStatus.retrying ?? 0),
    failed: jobsByStatus.failed ?? 0,
    processing: jobsByStatus.processing ?? 0,
    oldest_pending_due_at: oldestPendingDueAt,
    backlog_age_ms: backlogAgeMs,
    last_run: lastRun ?? null,
  };
}

export async function listSheetSyncJobs(query: SheetSyncJobsQuery) {
  const filter: Record<string, unknown> = {};
  if (query.status) {
    filter.status = query.status;
  }
  if (query.resource) {
    filter.resource = query.resource;
  }
  if (query.entity_id) {
    filter.entity_id = query.entity_id;
  }
  if (query.job_id) {
    filter._id = toObjectId(query.job_id);
  }

  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    SheetSyncJob.find(filter)
      .sort({ due_at: 1, priority: -1, createdAt: 1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    SheetSyncJob.countDocuments(filter),
  ]);

  return { items, total, page: query.page, limit: query.limit };
}

export async function listSheetSyncRuns(query: SheetSyncRunsQuery) {
  const filter: Record<string, unknown> = {};
  if (query.status) {
    filter.status = query.status;
  }

  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    SheetSyncRun.find(filter).sort({ started_at: -1 }).skip(skip).limit(query.limit).lean(),
    SheetSyncRun.countDocuments(filter),
  ]);

  return { items, total, page: query.page, limit: query.limit };
}

export async function getSheetSyncRunDetail(id: string) {
  if (!mongoose.isValidObjectId(id)) {
    throw new V1ServiceError("Invalid run id", 400);
  }
  const run = await SheetSyncRun.findById(id).lean();
  if (!run) {
    throw new V1ServiceError("Sheet sync run not found", 404);
  }
  const attempts = await SheetSyncAttempt.find({ run_id: id }).sort({ createdAt: 1 }).lean();
  return { run, attempts: attempts.map(attempt => ({ ...attempt, google_reasons: attempt.google_reasons ?? [] })) };
}

/** Receipt stage a filer sees for one saved record's sheet write. */
export type RecordSheetStage = "created" | "in_process" | "written" | "failed" | "not_tracked";

/**
 * Maps the record's newest outbox job to the receipt stage. "written" means the
 * worker finished the write; it does not prove the row's values (that is the
 * separate Owner contains check). A cancelled job was superseded by a delete
 * tombstone and no longer tracks this record's write.
 */
export function recordSheetStage(status: string | null | undefined): RecordSheetStage {
  switch (status) {
    case "pending":
      return "created";
    case "processing":
    case "retrying":
      return "in_process";
    case "synced":
      return "written";
    case "failed":
      return "failed";
    default:
      return "not_tracked";
  }
}

type SheetSyncTargetLike = {
  target?: string;
  tab_name?: string;
  row_number?: number;
  status?: string;
  last_synced_at?: Date;
};

const RECORD_MODELS: Record<SheetSyncRecordStatusQuery["entity_model"], mongoose.Model<any>> = {
  FormLead,
  CallLead,
  BookedLead,
  CancelledLead,
};

function receiptTargets(record: "self" | "booking", entries: SheetSyncTargetLike[] | undefined) {
  return (entries ?? []).map((entry) => ({
    record,
    target: entry.target ?? null,
    tab_name: entry.tab_name ?? null,
    status: entry.status ?? null,
    row_number: entry.row_number ?? null,
    last_synced_at: entry.last_synced_at ?? null,
  }));
}

const ACTIVE_RECEIPT_STATUSES = ["pending", "retrying", "processing"] as const;
const RECEIPT_JOB_FIELDS = { status: 1, resource: 1, attempts: 1, createdAt: 1, updatedAt: 1, last_error_at: 1 } as const;

type ReceiptJob = { _id: mongoose.Types.ObjectId; status: string };

/**
 * The job that speaks for the record's latest save. Any still-active job wins over a finished one:
 * a new save can coalesce onto an older `pending`/`retrying` job (keeping its old `createdAt`) after a
 * newer job already synced, and a booking can hold jobs under two coalescing keys (`booked_lead`,
 * `booking_chain`). Among active jobs a `processing` or `retrying` one is shown first; with none active,
 * the most recently updated job.
 */
export function receiptJob<J extends ReceiptJob>(active: readonly J[], latest: J | null): J | null {
  return active.find((job) => job.status === "processing" || job.status === "retrying") ?? active[0] ?? latest;
}

/**
 * Sanitized write receipt for one saved record: its active outbox job, else the
 * most recently updated one (`receiptJob`; reads the `{entity_model, entity_id, status}` index) and the record's stored
 * sheet targets. A cancellation also carries its booking's targets because the
 * cancellation chain rewrites the Booked Deals row. Read-only; no error text,
 * lease owner or tombstone data leaves the server.
 */
export async function getRecordSheetStatus(query: SheetSyncRecordStatusQuery) {
  const model = RECORD_MODELS[query.entity_model];
  const doc = await model
    .findById(query.entity_id)
    .select({ sheet_sync: 1, booked_lead: 1 })
    .lean<{ sheet_sync?: SheetSyncTargetLike[]; booked_lead?: mongoose.Types.ObjectId }>();
  if (!doc) {
    throw new V1ServiceError("Record not found", 404);
  }

  const entity = { entity_model: query.entity_model, entity_id: query.entity_id };
  const [active, latest, booking] = await Promise.all([
    SheetSyncJob.find({ ...entity, status: { $in: ACTIVE_RECEIPT_STATUSES } })
      .sort({ createdAt: -1, _id: -1 })
      .limit(10)
      .select(RECEIPT_JOB_FIELDS)
      .lean(),
    SheetSyncJob.findOne(entity).sort({ updatedAt: -1, _id: -1 }).select(RECEIPT_JOB_FIELDS).lean(),
    query.entity_model === "CancelledLead" && doc.booked_lead
      ? BookedLead.findById(doc.booked_lead).select({ sheet_sync: 1 }).lean<{ sheet_sync?: SheetSyncTargetLike[] }>()
      : Promise.resolve(null),
  ]);

  const mode = getSheetSyncMode();
  const job = receiptJob(active, latest);
  return {
    entity_model: query.entity_model,
    entity_id: query.entity_id,
    mode,
    // Only queued mode writes a job per save; in legacy/disabled mode an older job says nothing about this one.
    stage: mode === "queued" ? recordSheetStage(job?.status) : "not_tracked",
    job: job
      ? {
          id: job._id.toString(),
          status: job.status,
          resource: job.resource,
          attempts: job.attempts ?? 0,
          created_at: job.createdAt ?? null,
          updated_at: job.updatedAt ?? null,
          last_error_at: job.last_error_at ?? null,
        }
      : null,
    targets: [...receiptTargets("self", doc.sheet_sync), ...receiptTargets("booking", booking?.sheet_sync)],
  };
}

type JobRecordKind = "lead" | "booking" | "cancellation";
const RECORD_KIND: Record<SheetSyncEntityModel, JobRecordKind> = {
  FormLead: "lead",
  CallLead: "lead",
  BookedLead: "booking",
  CancelledLead: "cancellation",
};

/** Fields `planExpectedSheetTabs` reads to decide a lead's tabs, plus the links a chain follows. */
const JOB_RECORD_FIELDS = {
  sheet_sync: 1, lead_ref: 1, lead_model: 1, booked_lead: 1,
  ringcentral: 1, external_call_admission: 1, source_company: 1, lead_source_company: 1, source_granularity_id: 1,
  timestamp: 1, form_fill: 1, external_sheet_review: 1, duplicate: 1, bad_lead: 1, created_on_unmatched: 1, no_sync: 1,
} as const;

type JobRecordDoc = SheetContainsRecordFlags & {
  sheet_sync?: SheetSyncTargetLike[];
  lead_ref?: mongoose.Types.ObjectId;
  lead_model?: string;
  booked_lead?: mongoose.Types.ObjectId;
};

function sheetRows(entries: SheetSyncTargetLike[] | undefined) {
  return (entries ?? []).map((entry) => ({
    target: entry.target ?? null,
    tab_name: entry.tab_name ?? null,
    status: entry.status ?? null,
    row_number: entry.row_number ?? null,
    last_synced_at: entry.last_synced_at ?? null,
  }));
}

async function loadJobRecord(model: SheetSyncEntityModel, id: string): Promise<JobRecordDoc | null> {
  if (!mongoose.isValidObjectId(id)) return null;
  return RECORD_MODELS[model].findById(id).select(JOB_RECORD_FIELDS).lean<JobRecordDoc>();
}

function isSheetModel(model: string | undefined): model is SheetSyncEntityModel {
  return model !== undefined && model in RECORD_KIND;
}

/**
 * Every record one job writes, the saved record first, each with its stored tab and row and the tabs it
 * is expected on: a booking chain is the booking and its linked lead; a cancellation chain is the
 * cancellation, its booking and that booking's lead (the worker writes the booking and lead first); a lead job is the lead's Master Leads tabs. A delete
 * job's record is gone, so it is listed as a removal with no rows (tombstone data stays on the server).
 */
export async function sheetJobRecords(job: { resource: SheetSyncResource; entity_model: SheetSyncEntityModel; entity_id: string }) {
  const project = (model: SheetSyncEntityModel, id: string, doc: JobRecordDoc | null) => {
    const plan = doc ? planExpectedSheetTabs(model, { ...doc, _id: id }) : null;
    return {
      record: RECORD_KIND[model],
      entity_model: model,
      entity_id: id,
      found: doc !== null,
      removal: false,
      expected_tabs: plan ? plan.expected.map((tab) => tab.tabName) : [],
      skip_reason: plan?.skipReason ?? null,
      rows: sheetRows(doc?.sheet_sync),
    };
  };
  if (isDeleteResource(job.resource)) {
    return [{ record: RECORD_KIND[job.entity_model], entity_model: job.entity_model, entity_id: job.entity_id, found: false, removal: true, expected_tabs: [], skip_reason: null, rows: [] }];
  }
  const self = await loadJobRecord(job.entity_model, job.entity_id);
  const records = [project(job.entity_model, job.entity_id, self)];
  if (job.resource === "source_lead" || job.resource === "booked_lead") return records;

  const bookingId = job.resource === "cancellation_chain" ? self?.booked_lead?.toString() : job.entity_id;
  const booking = job.resource === "cancellation_chain" && bookingId ? await loadJobRecord("BookedLead", bookingId) : self;
  if (job.resource === "cancellation_chain" && bookingId) records.push(project("BookedLead", bookingId, booking));
  const leadId = booking?.lead_ref?.toString();
  if (leadId && isSheetModel(booking?.lead_model)) {
    records.push(project(booking.lead_model, leadId, await loadJobRecord(booking.lead_model, leadId)));
  }
  return records;
}

const JOB_STATUS_FIELDS = { ...RECEIPT_JOB_FIELDS, entity_model: 1, entity_id: 1 } as const;

/**
 * Sanitized status of the jobs a save answered with (`sheet_sync.jobs`), for its receipt: each job's stage
 * and every record it writes. Ids no longer in the outbox come back in `missing`; a retired job is normal,
 * and the receipt then reads the record's stored rows. Read-only; no error text, lease owner, tombstone or
 * spreadsheet id leaves the server.
 */
export async function getSheetSyncJobStatuses(query: SheetSyncJobStatusQuery) {
  const ids = [...new Set(query.ids)];
  const jobs = await SheetSyncJob.find({ _id: { $in: ids.map((id) => toObjectId(id)) } })
    .select(JOB_STATUS_FIELDS)
    .lean<Array<{
      _id: mongoose.Types.ObjectId; status: string; resource: SheetSyncResource; entity_model: SheetSyncEntityModel; entity_id: string;
      attempts?: number; createdAt?: Date; updatedAt?: Date; last_error_at?: Date;
    }>>();
  const mode = getSheetSyncMode();
  const byId = new Map(jobs.map((job) => [job._id.toString(), job]));
  const found = ids.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
  return {
    mode,
    jobs: await Promise.all(found.map(async (job) => ({
      id: job._id.toString(),
      status: job.status,
      // Only queued mode writes a job per save (see getRecordSheetStatus).
      stage: mode === "queued" ? recordSheetStage(job.status) : ("not_tracked" as RecordSheetStage),
      resource: job.resource,
      entity_model: job.entity_model,
      entity_id: job.entity_id,
      attempts: job.attempts ?? 0,
      created_at: job.createdAt ?? null,
      updated_at: job.updatedAt ?? null,
      last_error_at: job.last_error_at ?? null,
      records: await sheetJobRecords(job),
    }))),
    missing: ids.filter((id) => !byId.has(id)),
  };
}

const QUEUE_VIEW_STATUSES: Record<SheetSyncQueueQuery["view"], Array<"pending" | "retrying" | "processing" | "failed" | "synced">> = {
  stuck: ["processing"],
  awaiting: ["pending", "retrying", "processing"],
  failed: ["failed"],
  synced: ["synced"],
};
/** `{status: 1, due_at: 1, priority: -1, createdAt: 1}` read backwards: newest due first, served by the index. */
export const QUEUE_SORT = { due_at: -1, priority: 1, createdAt: -1 } as const;
const QUEUE_JOB_FIELDS = {
  status: 1, resource: 1, operation: 1, entity_model: 1, entity_id: 1, attempts: 1,
  due_at: 1, createdAt: 1, updatedAt: 1, last_error_at: 1,
} as const;

/**
 * The read-only Sheet queue tab (Owner, December 17: UI experience, no granular control): counts per view and one
 * bounded page of jobs, newest due first. Each job names the record it writes and its stage. No error text, lease
 * owner, tombstone, coalescing key or spreadsheet id leaves the server; a failure is a state. Retry stays automatic,
 * and the Owner-gated retry belongs to the security upgrade.
 *
 * Cost: the sort is the `{status, due_at, priority: -1, createdAt}` index read backwards, so a page is an index walk
 * with no in-memory sort, even on the ~170k synced jobs. Awaiting and failed are counted exactly (small sets); the
 * synced count is the collection estimate minus the other statuses, flagged approximate, so no page load walks the
 * synced keys. `cancelled` jobs belong to no view.
 */
export async function getSheetSyncQueue(query: SheetSyncQueueQuery) {
  const stuckFilter = { status: "processing" as const, updatedAt: { $lt: new Date(Date.now()-STUCK_AFTER_MS) } };
  const [awaiting, failed, cancelled, total, jobs, stuck] = await Promise.all([
    SheetSyncJob.countDocuments({ status: { $in: QUEUE_VIEW_STATUSES.awaiting } }),
    SheetSyncJob.countDocuments({ status: { $in: QUEUE_VIEW_STATUSES.failed } }),
    SheetSyncJob.countDocuments({ status: "cancelled" }),
    SheetSyncJob.estimatedDocumentCount(),
    SheetSyncJob.find(query.view === "stuck" ? stuckFilter : { status: { $in: QUEUE_VIEW_STATUSES[query.view] } })
      .sort(QUEUE_SORT)
      .skip((query.page - 1) * query.limit)
      .limit(query.limit + 1)
      .select(QUEUE_JOB_FIELDS)
      .lean<Array<{
        _id: mongoose.Types.ObjectId; status: string; resource: SheetSyncResource; operation?: string; entity_model: SheetSyncEntityModel;
        entity_id: string; attempts?: number; due_at?: Date; createdAt?: Date; updatedAt?: Date; last_error_at?: Date;
      }>>(),
    SheetSyncJob.countDocuments(stuckFilter),
  ]);
  const mode = getSheetSyncMode();
  return {
    mode,
    view: query.view,
    counts: { awaiting, failed, stuck, synced: Math.max(0, total - awaiting - failed - cancelled) },
    /** Views whose count is an estimate (the collection's metadata count, not a scan). */
    approximate_counts: ["synced"] as const,
    page: query.page,
    has_next_page: jobs.length > query.limit,
    items: jobs.slice(0, query.limit).map((job) => ({
      id: job._id.toString(),
      status: job.status,
      stage: mode === "queued" ? recordSheetStage(job.status) : ("not_tracked" as RecordSheetStage),
      resource: job.resource,
      removal: isDeleteResource(job.resource),
      operation: job.operation ?? null,
      entity_model: job.entity_model,
      entity_id: job.entity_id,
      attempts: job.attempts ?? 0,
      due_at: job.due_at ?? null,
      created_at: job.createdAt ?? null,
      updated_at: job.updatedAt ?? null,
      last_error_at: job.last_error_at ?? null,
    })),
  };
}

/**
 * Re-queues terminal jobs to `pending` with an immediate `due_at`, clearing the
 * lease so the next drain claims them. Defaults to `failed` jobs when no filter
 * is supplied. Returns the number actually re-queued and starts an admin drain
 * so retries run promptly without depending on the Vercel Queue wake-up path.
 */
export async function retrySheetSyncJobs(
  input: SheetSyncRetryInput,
  options: { startDrain?: () => void | Promise<void> } = {},
) {
  const filter: Record<string, unknown> = {};
  if (input.job_ids && input.job_ids.length > 0) {
    filter._id = {
      $in: input.job_ids.map((id) => toObjectId(id)),
    };
  } else {
    filter.status = { $in: input.statuses ?? ["failed"] };
  }

  const ids = await SheetSyncJob.find(filter).limit(input.limit).select({ _id: 1 }).lean();
  if (ids.length === 0) {
    return { requeued: 0, drain_started: false };
  }

  const result = await SheetSyncJob.updateMany(
    { _id: { $in: ids.map((doc) => doc._id) } },
    {
      $set: {
        status: "pending",
        due_at: new Date(),
        attempts: 0,
        stale_reclaims: 0,
        created_by: "admin",
      },
      $unset: { leased_until: "", lease_owner: "", last_error: "", last_error_at: "" },
    },
  );

  if (result.modifiedCount > 0) {
    const startDrain = options.startDrain ?? startAdminSheetSyncDrain;
    await startDrain();
  }

  return { requeued: result.modifiedCount, drain_started: result.modifiedCount > 0 };
}

function startAdminSheetSyncDrain(): void {
  waitUntil(
    runSheetSyncDrain("admin").catch((error) => {
      logger.error({ err: error, msg: "sheet_sync.admin_retry.drain_failed" });
    }),
  );
}
