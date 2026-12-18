/** One bounded page. Dry run first, then --apply=<reviewed digest> only with Owner approval. */
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { getMongoDatabaseName } from "../../src/config/domain/runtime";
import { connectMongo, withTransaction } from "../../src/db";
import { getSalesOutreachFollowupScheduleModel, getSalesOutreachProjectionModel } from "../../src/models/salesOutreach";
import { salesOutreachConfigurationLoader } from "../../src/services/salesOutreach/config/load";
import { evaluationAdmissionOf, prepareSubjectEvaluation } from "../../src/services/salesOutreach/evaluation/evaluateJob";
import { mongoEvaluationStore } from "../../src/services/salesOutreach/evaluation/store";
import { assertProductionWriterMatchesDeployment } from "../lib/production-writer-guard";
import { assertTargetMatchesDatabase } from "../lib/sales-outreach-indexes";
import { parseArgs } from "node:util";

const database = getMongoDatabaseName();
const limit = 50;

async function page(after: string | undefined, approved?: Set<string>) {
  const rows = await getSalesOutreachFollowupScheduleModel().find({
    status: "active", kind: "callback", ...(after ? { subject_id: { $gt: new mongoose.Types.ObjectId(after) } } : {}),
  }, { subject_id: 1, revision: 1 }).hint("sod_followup_active_unique").sort({ subject_id: 1 }).limit(limit + 1).maxTimeMS(4000).lean();
  const batch = rows.slice(0, limit);
  const eligible = [];
  let unproven = 0;
  for (const row of batch) {
    const candidate = await withTransaction(async session => {
      const projection = await getSalesOutreachProjectionModel().findOne({ subject_id: row.subject_id },
        { "detail.callback": 1 }).session(session).maxTimeMS(4000).lean();
      const callback = (projection?.detail as { callback?: { plan_id: string; outcome: string; fulfilled_by_event_id: string } } | null)?.callback;
      if (callback?.plan_id !== String(row._id) || !["fulfilled", "fulfilled_late"].includes(callback.outcome)) return null;
      const admission = evaluationAdmissionOf(await salesOutreachConfigurationLoader.inspect(session));
      if (!admission.ok) throw new Error(admission.status);
      const current = await prepareSubjectEvaluation(String(row.subject_id), admission.context, new Date(), mongoEvaluationStore, session, true);
      const proof = current?.fulfillment;
      if (!proof || proof.plan.id !== callback.plan_id || proof.plan.revision !== row.revision ||
          proof.eventId !== callback.fulfilled_by_event_id || current.result.callback?.outcome !== callback.outcome) return false;
      const key = JSON.stringify([proof.plan.id, proof.plan.revision, proof.eventId, proof.endedAt]);
      if (approved && !approved.has(key)) return false;
      if (approved && !await mongoEvaluationStore.setCallbackFulfillment(proof.plan, proof.endedAt, session)) throw new Error("Plan changed");
      return key;
    });
    if (candidate === false) unproven++;
    else if (candidate) eligible.push(candidate);
  }
  const digest = createHash("sha256").update(JSON.stringify([database, after, eligible])).digest("hex");
  return { keys: eligible, scanned: batch.length, eligible: eligible.length, unproven, digest,
    next: rows.length > limit ? String(batch.at(-1)!.subject_id) : null };
}

async function main() {
  const { values: { target, after, apply } } = parseArgs({ options: {
    target: { type: "string" }, after: { type: "string" }, apply: { type: "string" },
  } });
  assertTargetMatchesDatabase(target ?? "", database);
  if (after !== undefined && !/^[a-f\d]{24}$/.test(after)) throw new Error("Invalid cursor");
  mongoose.set("autoCreate", false);
  mongoose.set("autoIndex", false);
  await connectMongo();
  const { keys, ...before } = await page(after);
  console.log(JSON.stringify({ database, mode: "dry-run", ...before }));
  if (apply === undefined) return;
  if (apply !== before.digest || !before.eligible) throw new Error("No matching reviewed batch");
  await assertProductionWriterMatchesDeployment();
  const applied = await page(after, new Set(keys));
  const verification = await page(after);
  console.log(JSON.stringify({ mode: "apply", changed: applied.eligible, remainingOnPage: verification.eligible }));
  if (applied.digest !== before.digest || verification.keys.some(key => keys.includes(key))) throw new Error("Recheck batch");
}

main().catch(error => {
  console.error("Callback cleanup failed", error.name, error.code ?? "check target, configuration and reviewed batch");
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
