import mongoose, { type ClientSession } from "mongoose";
import { getMongoDatabaseName } from "../../config/domain";
import { getFormLeadModel, type FormLeadDocument } from "../../models/FormLead";
import { logger } from "../../logger";
import { submitFormLeadToCrm } from "./crm.service";
import type { CrmSubmitResult } from "./types";

const schema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, required: true },
  status: { type: String, enum: ["pending", "sending", "synced", "failed", "review"], required: true },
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

export async function granotDeliveryStatus(id: mongoose.Types.ObjectId, missingStatus = "unconfirmed") {
  const row = await deliveries().findById(id).lean();
  return { status: row?.status ?? missingStatus, response: row?.response ?? "" };
}

export type GranotEvidence = { status: "synced" | "pending" | "review" | "failed"; response: string };
export function deliveryEvidence(result: CrmSubmitResult, attempts: number): GranotEvidence {
  const status = result.ok ? "synced" : result.safeToRetry && attempts < 5 ? "pending" :
    result.status === 0 || result.status >= 500 ? "review" : "failed";
  return { status, response: (result.responseText || result.error || "").slice(0, 1024) };
}

/** Seed a backfill with the result of a POST that ran while Mongo was down. */
export async function rememberOutageDelivery(id: mongoose.Types.ObjectId, evidence: GranotEvidence) {
  const work = deliveries();
  await work.updateOne({ _id: id }, { $setOnInsert: {
    ...evidence, due_at: new Date(), attempts: 1,
  } }, { upsert: true });
  if (evidence.status === "synced") {
    await work.updateOne({ _id: id, status: { $ne: "synced" } }, { $set: evidence });
  } else if (evidence.status === "review" || evidence.status === "failed") {
    await work.updateOne({ _id: id, status: "pending" }, { $set: evidence });
  }
}

/** A crash after claiming may mean Granot received the POST. Only definitely unsent work is reclaimed. */
export async function deliverFormLead(lead: FormLeadDocument, label: string) {
  const work = deliveries();
  const claim = await work.findOneAndUpdate({
    _id: lead._id, status: "pending", due_at: { $lte: new Date() },
  }, { $set: { status: "sending" }, $inc: { attempts: 1 } }, { returnDocument: "after" }).lean();
  if (!claim) return granotDeliveryStatus(lead._id);

  const result = await submitFormLeadToCrm(lead, { companyLabel: label });
  const { status, response } = deliveryEvidence(result, claim.attempts);
  const retry = status === "pending";
  try {
    await work.updateOne({ _id: lead._id, status: "sending", attempts: claim.attempts }, {
      $set: { status, response, due_at: retry ? new Date(Date.now() + 60_000 * 2 ** claim.attempts) : null },
    });
  } catch (error) {
    // We know the gateway outcome. The persisted sending claim prevents a blind resend.
    logger.error({ err: error, msg: "crm.form_lead.result_write_failed", leadId: String(lead._id), status });
  }
  return { status, response };
}

export async function drainGranotDeliveries() {
  const work = deliveries();
  await work.updateMany({ status: "sending", updatedAt: { $lt: new Date(Date.now() - 15 * 60_000) } },
    { $set: { status: "review", response: "Interrupted after claiming delivery" } });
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
      if (!lead.post_to_granot || lead.duplicate) {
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
