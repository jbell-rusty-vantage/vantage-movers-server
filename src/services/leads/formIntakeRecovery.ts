import mongoose from "mongoose";
import { waitUntil } from "@vercel/functions";
import { send } from "@vercel/queue";
import { ZodError } from "zod";
import { getMongoDatabaseName, isTestMode } from "../../config/domain";
import { generateLeadId } from "../../utils/ids";
import { rememberOutageDelivery, type GranotEvidence } from "../crm/formLeadDelivery";
import type { FormLeadIngestionResult } from "./formLead.service";
import { isWebsiteIntake, postWhileMongoOffline, sendRetainedForm } from "./websiteGranotRecovery";
import { connectMongo } from "../../db";
import { logger } from "../../logger";
import { createFormLeadSchema, type CreateFormLeadInput } from "../../validation/v1.validation";
import { runExistingCreateFormLead } from "../domainCommands/existingWrites";
import {
  DomainCommandContextError, DomainCommandIdempotencyConflictError, type CanonicalCommandContext,
} from "../domainCommands/types";
import { AppError, ServiceUnavailableError } from "../errors";

export type FormIntake = { data: CreateFormLeadInput; context: CanonicalCommandContext };

const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  intake: { type: mongoose.Schema.Types.Mixed, required: true },
  due_at: { type: Date, required: true },
  attempts: { type: Number, default: 0 },
  status: { type: String, enum: ["pending", "review"], default: "pending" },
}, { collection: "form_intake_recovery", timestamps: true, versionKey: false });
schema.index({ status: 1, due_at: 1 });

function receipts() {
  return mongoose.connection.useDb(getMongoDatabaseName(), { useCache: true }).model("FormIntakeRecovery", schema);
}

/** The request itself cannot be trusted as a new form: malformed, or a reused key with other contents. */
function isUnusableRequest(error: unknown) {
  return error instanceof ZodError || error instanceof DomainCommandContextError ||
    error instanceof DomainCommandIdempotencyConflictError;
}

/** Trying the same create again cannot help. The customer's details are still good for Granot. */
function isPermanentFailure(error: unknown) {
  return isUnusableRequest(error) || error instanceof mongoose.Error.ValidationError ||
    (error instanceof AppError && error.statusCode < 500);
}

export async function retainFormIntake(intake: FormIntake, evidence?: GranotEvidence) {
  await connectMongo();
  if (evidence) await rememberOutageDelivery(new mongoose.Types.ObjectId(intake.context.command_id), evidence);
  await receipts().updateOne({ _id: intake.context.command_id }, {
    $setOnInsert: { intake, due_at: new Date() },
  }, { upsert: true });
}

export const FORM_INTAKE_RECOVERY_TOPIC = "form-intake-recovery";
export type FormRecoveryMessage =
  | { kind: "deliver"; intake: FormIntake }
  | { kind: "backfill"; intake: FormIntake; evidence?: GranotEvidence };

async function queueIntake(message: FormRecoveryMessage) {
  if (process.env.VERCEL_ENV !== "production" || isTestMode()) {
    throw new Error("Production form intake recovery queue unavailable in this environment");
  }
  await send(FORM_INTAKE_RECOVERY_TOPIC, message, {
    retentionSeconds: 7 * 86400, idempotencyKey: message.kind + ":" + message.intake.context.command_id,
  });
}

type RunInBackground = (finish: () => Promise<FormLeadIngestionResult>) => void;

const recovery = {
  create: (intake: FormIntake, runInBackground?: RunInBackground) => runExistingCreateFormLead({
    ...intake, intakeLeadId: new mongoose.Types.ObjectId(intake.context.command_id), runInBackground,
  }),
  retain: retainFormIntake, enqueue: queueIntake, sendRetained: sendRetainedForm, sendOffline: postWhileMongoOffline,
  keepAlive: waitUntil as (work: Promise<unknown>) => void,
};

export async function consumeFormRecovery(message: FormRecoveryMessage, overrides: Partial<typeof recovery> = {}) {
  const deps = { ...recovery, ...overrides };
  const intake = { ...message.intake, data: createFormLeadSchema.parse(message.intake.data) };
  if (!isWebsiteIntake(intake)) throw new Error("Unexpected form recovery source");
  if (message.kind === "backfill") {
    await deps.retain(intake, message.evidence);
    return;
  }
  // Delivery is independent of Mongo. The second message retries only storage and
  // carries Granot's receipt. A crash between POST and handoff can redeliver the POST.
  const evidence = await deps.sendOffline(intake);
  try {
    await deps.enqueue({ kind: "backfill", intake, evidence });
  } catch {
    await deps.retain(intake, evidence);
  }
}

/**
 * Granot, the text and the sheets for a lead that has committed, after the visitor has their answer.
 * If the instance dies here, the pending rows saved with the lead are picked up by the five-minute drains.
 */
async function finishInBackground(
  intake: FormIntake, finish: () => Promise<FormLeadIngestionResult>, deps: typeof recovery,
) {
  try {
    const data = await finish();
    // The primary transaction can commit immediately before Mongo goes down.
    // Give the outage worker the pending delivery.
    if (data.crm_sync_status === "unconfirmed" && data.lead.post_to_granot) {
      await captureWithoutMongo(intake, true, deps);
    }
  } catch (error) {
    logger.error({ err: error, msg: "form_intake.background_failed", receipt: intake.context.command_id });
  }
}

/** Answers as soon as the lead is saved, or safely held for recovery. */
export async function createWebsiteFormWithRecovery(request: FormIntake, overrides: Partial<typeof recovery> = {}) {
  const deps = { ...recovery, ...overrides };
  const intake = { ...request, data: {
    ...request.data, lid: request.data.lid ?? generateLeadId(),
    timestamp: request.data.timestamp ?? new Date(),
  } };
  try {
    const { data } = await deps.create(intake, (finish) => deps.keepAlive(finishInBackground(intake, finish, deps)));
    return { kind: "created" as const, data };
  } catch (error) {
    if (isUnusableRequest(error)) throw error;
    // Whatever else went wrong, we hold the customer's details, so Granot still gets them.
    logger.error({ err: error, msg: "form_intake.create_failed", requestId: intake.context.actor.request_id });
  }
  const receipt = intake.context.command_id;
  const queued = { kind: "queued" as const, receipt };
  let retained = false;
  try {
    await deps.retain(intake);
    retained = true;
    await deps.sendRetained(intake);
    return queued;
  } catch (error) {
    logger.error({ err: error, msg: "form_intake.mongo_recovery_unavailable", receipt, retained });
  }
  return captureWithoutMongo(intake, retained, deps);
}

async function captureWithoutMongo(intake: FormIntake, retained: boolean, deps: typeof recovery) {
  const receipt = intake.context.command_id;
  const queued = { kind: "queued" as const, receipt };
  try {
    await deps.enqueue({ kind: "deliver", intake });
    return queued;
  } catch {
    logger.error({ msg: "form_intake.outage_queue_unavailable", receipt });
  }
  // Even when both storage paths fail, try Granot. Carry its result through
  // either storage path if one recovers during the HTTP round trip.
  let evidence: GranotEvidence | undefined;
  try {
    evidence = await deps.sendOffline(intake);
  } catch {
    logger.error({ msg: "form_intake.outage_post_unconfirmed", receipt });
  }
  try {
    await deps.enqueue({ kind: "backfill", intake, evidence });
    return queued;
  } catch {
    logger.error({ msg: "form_intake.backfill_queue_unavailable", receipt });
  }
  try {
    await deps.retain(intake, evidence);
    return queued;
  } catch {
    logger.error({ msg: "form_intake.backfill_unconfirmed", receipt, crm: evidence?.status, retained });
  }
  if (retained) return queued;
  if (evidence?.status === "synced") return { kind: "granot_only" as const, receipt };
  throw new ServiceUnavailableError("Unable to confirm form capture. Please retry.");
}

export async function drainFormIntakes() {
  const work = receipts();
  const due = await work.find({ status: "pending", due_at: { $lte: new Date() } }).sort({ due_at: 1 }).limit(10).select("_id").lean();
  for (const { _id } of due) {
    const claimed = await work.findOneAndUpdate({ _id, status: "pending", due_at: { $lte: new Date() } }, {
      $set: { due_at: new Date(Date.now() + 15 * 60_000) }, $inc: { attempts: 1 },
    }, { returnDocument: "after" }).lean();
    if (!claimed) continue;
    try {
      const intake = claimed.intake as FormIntake;
      await recovery.create({ data: createFormLeadSchema.parse(intake.data), context: intake.context });
      await work.deleteOne({ _id, attempts: claimed.attempts });
    } catch (error) {
      let delivery: string | undefined = "pending";
      try { delivery = await sendRetainedForm(claimed.intake as FormIntake); }
      catch (err) { logger.error({ err, msg: "form_intake.retained_granot_failed", receipt: _id }); }
      if (delivery === "closed") {
        // The lead was saved, then deleted on purpose: there is nothing to recover.
        await work.deleteOne({ _id, attempts: claimed.attempts });
        continue;
      }
      // This receipt is what retries Granot for an unsaved lead, so keep it until that delivery settles.
      const sending = delivery === "pending" || delivery === "sending";
      const review = claimed.attempts >= 12 || (isPermanentFailure(error) && !sending);
      if (review) await work.updateOne({ _id, attempts: claimed.attempts }, { $set: { status: "review" } });
      logger.error({ msg: "form_intake.recovery_failed", receipt: _id, attempts: claimed.attempts, review });
    }
  }
  return due.length;
}
