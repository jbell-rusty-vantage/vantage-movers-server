import mongoose, { type ClientSession } from "mongoose";
import { getMongoDatabaseName } from "../../config/domain";
import { getFormLeadModel, type FormLeadDocument } from "../../models/FormLead";
import { logger } from "../../logger";
import { recordCrmFailedDailyOperationsFact } from "../dailyOperations/recordDomainFacts";
import { submitFormLeadToCrm } from "./crm.service";
import type { CrmSubmitResult } from "./types";

const schema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, required: true },
  status: { type: String, enum: ["pending", "sending", "synced", "failed", "review", "closed"], required: true },
  due_at: Date,
  attempts: { type: Number, default: 0 },
  response: String,
}, { collection: "form_lead_granot_deliveries", timestamps: true, versionKey: false });
schema.index({ status: 1, due_at: 1 });

function deliveries() {
  const db = mongoose.connection.useDb(getMongoDatabaseName(), { useCache: true });
  return db.model("FormLeadGranotDelivery", schema);
}

export async function recordGranotIntent(lead: FormLeadDocument, session?: ClientSession) {
  await deliveries().updateOne({ _id: lead._id }, {
    $setOnInsert: { status: "pending", due_at: new Date(), attempts: 0 },
  }, { upsert: true, session });
}

/**
 * Called in the transaction that deletes a Form Lead: nothing is left to send, so nobody is alerted.
 * The row is kept as `closed`, never removed: a send, retry or backfill still running finds it and stops,
 * where a missing row would read as an outage and post the deleted lead again.
 * `failed` and `review` already need a person, so they keep their alert.
 */
export async function closeGranotDelivery(id: mongoose.Types.ObjectId, session?: ClientSession) {
  await deliveries().updateOne({ _id: id, status: { $in: ["pending", "sending"] } }, {
    $set: { status: "closed", due_at: null },
  }, { session });
}

export async function granotDeliveryStatus(id: mongoose.Types.ObjectId, missingStatus = "unconfirmed") {
  const row = await deliveries().findById(id).lean();
  return { status: row?.status ?? missingStatus, response: row?.response ?? "" };
}

/** About three hours of retries (2, 4, 8, 16, 32, 60, 60 minutes) before a person is alerted. */
const MAX_ATTEMPTS = 8;
const retryDelay = (attempts: number) => 60_000 * Math.min(2 ** attempts, 60);

export type GranotEvidence = { status: "synced" | "pending" | "review" | "failed"; response: string };
/**
 * Everything but an explicit refusal is sent again, even when the first POST may have arrived.
 * Losing a lead is worse than a repeat, which Granot handles (Owner rule, 2026-12-28).
 */
export function deliveryEvidence(result: CrmSubmitResult, attempts: number): GranotEvidence {
  const status = result.ok ? "synced" : !result.retryable ? "failed" : attempts < MAX_ATTEMPTS ? "pending" : "review";
  return { status, response: (result.responseText || result.error || "").slice(0, 1024) };
}

/** Seed a backfill with the result of a POST that ran while Mongo was down. */
export async function rememberOutageDelivery(id: mongoose.Types.ObjectId, evidence: GranotEvidence) {
  const work = deliveries();
  await work.updateOne({ _id: id }, { $setOnInsert: {
    ...evidence, due_at: new Date(), attempts: 1,
  } }, { upsert: true });
  if (evidence.status === "synced") {
    await work.updateOne({ _id: id, status: { $nin: ["synced", "closed"] } }, { $set: evidence });
  } else if (evidence.status === "review" || evidence.status === "failed") {
    await work.updateOne({ _id: id, status: "pending" }, { $set: evidence });
  }
}

export type GranotDeliveryIssue = {
  id: string;
  lead_id: string | null;
  /** `refused`: Granot said no. `unconfirmed`: it may have arrived. `not_saved`: recovery never created the lead. */
  problem: "refused" | "unconfirmed" | "not_saved";
  source: string | null;
  detail: string;
  submitted_at: string;
  stopped_at: string;
};

/**
 * Website leads that will not reach Granot without a person: final refusals, unconfirmed posts and
 * intakes whose recovery gave up. Deliveries still retrying are left out. Read-only and free of
 * customer contact details; `vantage-critical-alerts` emails what it returns.
 */
export async function listGranotDeliveryIssues(since: Date): Promise<GranotDeliveryIssue[]> {
  const stopped = { updatedAt: { $gte: since } };
  const db = mongoose.connection.useDb(getMongoDatabaseName(), { useCache: true });
  const [rows, intakes] = await Promise.all([
    deliveries().find({ status: { $in: ["failed", "review"] }, ...stopped }).sort({ updatedAt: 1 }).limit(1000).lean(),
    db.collection<{ _id: string; updatedAt: Date; intake?: { data?: { source_company?: string } } }>("form_intake_recovery")
      .find({ status: "review", ...stopped }, { projection: { updatedAt: 1, "intake.data.source_company": 1 } })
      .sort({ updatedAt: 1 }).limit(1000).toArray(),
  ]);
  const leads = await getFormLeadModel().find({ _id: { $in: rows.map((row) => row._id) } })
    .select("crm_source_label_snapshot source_company").lean();
  const byId = new Map(leads.map((lead) => [String(lead._id), lead]));
  return [
    ...rows.map((row): GranotDeliveryIssue => {
      const lead = byId.get(String(row._id));
      return {
        id: String(row._id), lead_id: lead ? String(row._id) : null,
        problem: row.status === "failed" ? "refused" : "unconfirmed",
        source: lead?.crm_source_label_snapshot ?? lead?.source_company ?? null,
        detail: (row.response ?? "").slice(0, 200),
        submitted_at: row._id.getTimestamp().toISOString(), stopped_at: row.updatedAt.toISOString(),
      };
    }),
    ...intakes.map((row): GranotDeliveryIssue => ({
      id: `intake:${row._id}`, lead_id: null, problem: "not_saved", source: row.intake?.data?.source_company ?? null,
      detail: "", submitted_at: new mongoose.Types.ObjectId(row._id).getTimestamp().toISOString(),
      stopped_at: row.updatedAt.toISOString(),
    })),
  ];
}

/** One atomic claim per attempt. `ignoreBackoff` is for a caller that already paces its own retries. */
export async function deliverFormLead(lead: FormLeadDocument, label: string, { ignoreBackoff = false } = {}) {
  const work = deliveries();
  const claim = await work.findOneAndUpdate({
    _id: lead._id, status: "pending", ...(!ignoreBackoff && { due_at: { $lte: new Date() } }),
  }, { $set: { status: "sending" }, $inc: { attempts: 1 } }, { returnDocument: "after" }).lean();
  if (!claim) return granotDeliveryStatus(lead._id);

  const result = await submitFormLeadToCrm(lead, { companyLabel: label });
  const { status, response } = deliveryEvidence(result, claim.attempts);
  const retry = status === "pending";
  try {
    const written = await work.updateOne({ _id: lead._id, status: "sending", attempts: claim.attempts }, {
      $set: { status, response, due_at: retry ? new Date(Date.now() + retryDelay(claim.attempts)) : null },
    });
    if (!written.matchedCount) {
      const current = await granotDeliveryStatus(lead._id);
      if (current.status === "closed") return current; // Deleted while Granot was answering.
    }
  } catch (error) {
    // The claim stays `sending`; the drain sends it again after 15 minutes.
    logger.error({ err: error, msg: "crm.form_lead.result_write_failed", leadId: String(lead._id), status });
  }
  // Daily Operations counts a lead that needs a person, not an attempt that is about to be repeated.
  if (status === "failed" || status === "review") {
    await recordCrmFailedDailyOperationsFact({
      leadId: String(lead._id), leadModel: "FormLead", customer_name: lead.name, phone: lead.phone_number,
      source_company: lead.source_company, detail: result.error ?? `crm_http_${result.status}`,
    });
  }
  return { status, response };
}

export async function drainGranotDeliveries() {
  const work = deliveries();
  const interrupted = { status: "sending" as const, updatedAt: { $lt: new Date(Date.now() - 15 * 60_000) } };
  await work.updateMany({ ...interrupted, attempts: { $gte: MAX_ATTEMPTS } },
    { $set: { status: "review", response: "Interrupted after claiming delivery" } });
  await work.updateMany(interrupted, { $set: { status: "pending", due_at: new Date() } });
  const due = await work.find({ status: "pending", due_at: { $lte: new Date() } }).sort({ due_at: 1 }).limit(20).select("_id").lean();
  for (const { _id } of due) {
    try {
      const lead = await getFormLeadModel().findById(_id);
      if (!lead) {
        // A recovery receipt may precede the FormLead. A missing lead cannot be sent by the drainer.
        const expired = _id.getTimestamp().getTime() < Date.now() - 24 * 60 * 60_000;
        await work.updateOne({ _id, status: "pending" }, { $set: expired
          ? { status: "review", response: "Lead unavailable for delivery", due_at: null }
          : { due_at: new Date(Date.now() + 15 * 60_000) } });
        continue;
      }
      if (!lead.post_to_granot) {
        await work.deleteOne({ _id, status: "pending" });
        continue;
      }
      await deliverFormLead(lead, lead.crm_source_label_snapshot ?? "");
    } catch (error) {
      logger.error({ err: error, msg: "crm.form_lead.recovery_failed", leadId: String(_id) });
    }
  }
  return due.length;
}
