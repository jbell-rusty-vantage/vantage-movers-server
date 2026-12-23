import assert from "node:assert/strict";
import { after, test } from "node:test";
import mongoose from "mongoose";
import { GRANOT_LIFECYCLE_FLAG_DEFAULTS } from "../../config/domain/granotLifecycle";
import { getMongoDatabaseName } from "../../config/domain/runtime";
import { connectMongo } from "../../db";
import { getSalesOutreachSubjectModel } from "../../models/salesOutreach";
import { getSalesIntelligenceJobModel } from "../../models/SalesIntelligenceJob";
import { Agent } from "../../models/Agent";
import { getCallLeadModel } from "../../models/CallLead";
import { getEntityChangeModel } from "../../models/EntityChange";
import { getGranotCrmSourceModel } from "../../models/GranotCrmSource";
import { getGranotLifecycleActivationModel } from "../../models/GranotLifecycleActivation";
import { getGranotObservationReceiptModel } from "../../models/GranotObservationReceipt";
import { getLeadSourceCompanyModel } from "../../models/LeadSourceCompany";
import { getLeadSourceGranularityModel } from "../../models/LeadSourceGranularity";
import { getRepIdentityLinkModel } from "../../models/RepIdentityLink";
import { getSynchronizationDecisionModel } from "../../models/SynchronizationDecision";
import { normalizeJobNo } from "../bookings/bookingIdentity";
import type { DurableActor } from "../durableWork/types";
import { applyScheduledLeadChange } from "./scheduledLeadChange";
import { nominateLeadChanges } from "../salesOutreach/subjects/feed";
import { buildSubjectFacts } from "../salesOutreach/subjects/subjectBuilder";
import { mongoDeskSubjectStore } from "../salesOutreach/subjects/store";
import { GranotAutomationRun } from "../../models/GranotAutomationRun";
import { reviewScheduledRun } from "../granotHistory/scheduledRunArchive";
import { computeChecksum } from "../durableWork";
import { assembleEstimatesPlan, runGranotWorker } from "./runWorkflow";
import { parseEstimatesInProcessHtml } from "./estimatesInProcess";

const LIVE_NAME = "Live Caller";
const LIVE_EMAIL = "live.caller@example.test";
const MOVE_DATE = "11/20/2026";
const STORED_MOVE_DATE = new Date("2026-11-20T05:00:00.000Z");

const writeFlags = {
  ...GRANOT_LIFECYCLE_FLAG_DEFAULTS,
  shadow_mode: false,
  lead_writes_enabled: true,
  processing_enabled: true,
};

async function replicaReady(t: { skip: (reason: string) => void }): Promise<boolean> {
  if (process.env.GRANOT_LIFECYCLE_REPLICA_TESTS !== "true") {
    t.skip("Replica-set proof is opt-in via GRANOT_LIFECYCLE_REPLICA_TESTS=true.");
    return false;
  }
  if (!/^testvantagemovers(?:_[a-z0-9]+)?$/i.test(getMongoDatabaseName())) {
    t.skip("Replica-set proof requires TEST_MODE=true before process start.");
    return false;
  }
  await connectMongo();
  if (!/^testvantagemovers(?:_[a-z0-9]+)?$/i.test(mongoose.connection.db?.databaseName ?? "")) {
    t.skip("Refusing replica-set proof against a non-test database.");
    return false;
  }
  const hello = await mongoose.connection.db?.admin().command({ hello: 1 });
  if (!hello || hello.setName == null) {
    t.skip("Connected Mongo is not a replica set.");
    return false;
  }
  return true;
}

after(async () => {
  await mongoose.disconnect().catch(() => undefined);
});

function objectId(): mongoose.Types.ObjectId {
  return new mongoose.Types.ObjectId();
}

async function postActivationCaptureAt(): Promise<Date> {
  const Activation = getGranotLifecycleActivationModel();
  const existing = await Activation.findOne({ key: "granot_lifecycle" }).lean();
  if (existing?.activated_at) {
    return new Date(new Date(existing.activated_at).getTime() + 60 * 60 * 1000);
  }
  const activatedAt = new Date("2026-08-17T14:00:00.000Z");
  try {
    await Activation.create({
      key: "granot_lifecycle",
      activated_at: activatedAt,
      activated_by: {
        actor_type: "owner",
        actor_id: "eip-replica",
        actor_label: "Estimates Replica Owner",
        actor_role: "owner",
        request_id: "eip-replica-activation",
        origin: "vantage_admin",
      },
      reason: "Synthetic Estimates in Process replica activation fixture.",
      processor_version: "estimates-replica",
    });
  } catch {
    const raced = await Activation.findOne({ key: "granot_lifecycle" }).lean();
    if (raced?.activated_at) {
      return new Date(new Date(raced.activated_at).getTime() + 60 * 60 * 1000);
    }
    throw new Error("Unable to seed Granot lifecycle activation for replica tests.");
  }
  return new Date("2026-08-18T16:00:00.000Z");
}

function estimatesHtml(input: {
  label: string;
  user: string;
  rows: Array<{ job: string; phone: string; priority: string }>;
}): string {
  const headers = ["job_no", "open_date", "follow_up", "user", "customer", "email", "phone1", "phone2", "from_city", "from_state", "from_zip", "to_city", "to_state", "to_zip", "cf", "miles", "lbs", "rate", "source", "move_date", "ref_no"];
  const body = input.rows
    .map(
      (row) => `<tr>
        <td><a href="#synthetic">${row.job}</a><br><br><b>FLAG</b></td><td>10/12/2026 12:44:11 am</td><td>10/12/2026 <br><b>prior: ${row.priority}</b></td><td>${input.user}</td>
        <td>Granot Customer</td><td>granot@example.test<br><b>VALID</b></td><td>${row.phone}</td><td>5550009999</td>
        <td>Miami</td><td>FL</td><td>33101</td><td>Tampa</td><td>FL</td><td>33601</td>
        <td>250</td><td>12</td><td>400</td><td>1.5</td><td>${input.label}</td>
        <td><b>${MOVE_DATE}</b><br>11/21/2026</td><td></td>
      </tr>`,
    )
    .join("");
  return `<h1>Follow-Up Estimates, Total of: ${input.rows.length} Transactions</h1><table>
    <tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr>
    ${body}
    <tr>${headers.map((header) => `<td>${header === "customer" ? "Totals" : header === "cf" ? "900" : ""}</td>`).join("")}</tr>
  </table>`;
}

test("estimates apply fills a RingCentral Call Lead and leaves a conflicting or unmatched row alone", async (t) => {
  if (!(await replicaReady(t))) return;
  const suffix = objectId().toHexString();
  const label = `EIP Synthetic Calls ${suffix}`;
  const username = `EIP${suffix.slice(0, 8).toUpperCase()}`;
  const companyId = objectId();
  const granularityId = objectId();
  const agentId = objectId();
  const linkId = objectId();
  const freshId = objectId();
  const quotedId = objectId();
  const conflictId = objectId();
  const phoneBase = Number(suffix.replace(/\D/g, "").padEnd(7, "0").slice(0, 7));
  const phone = (offset: number) => `555${String((phoneBase + offset) % 10_000_000).padStart(7, "0")}`;
  const freshPhone = phone(1);
  const quotedPhone = phone(2);
  const conflictPhone = phone(3);
  const unmatchedPhone = phone(4);
  const freshJob = `91${suffix.slice(0, 6)}`;
  const quotedJob = `92${suffix.slice(0, 6)}`;
  const incomingConflictJob = `93${suffix.slice(0, 6)}`;
  const storedConflictJob = `94${suffix.slice(0, 6)}`;
  const unmatchedJob = `95${suffix.slice(0, 6)}`;
  const runId = objectId().toHexString();
  const capturedAt = await postActivationCaptureAt();
  const initiator: DurableActor = {
    actor_type: "system",
    actor_id: "granot-estimates-in-process-cron",
    actor_label: "Estimates in Process",
    actor_role: "system",
    request_id: runId,
    origin: "vantage_admin",
  };
  const CallLead = getCallLeadModel();
  const createdLeadIds = [freshId, quotedId, conflictId];

  await getLeadSourceCompanyModel().create({
    _id: companyId,
    company_slug: `eip-call-${suffix}`,
    name: `EIP Call ${suffix}`,
    owner_label: `EIP Call ${suffix}`,
    active: true,
    created_from: "test",
  });
  await getLeadSourceGranularityModel().create({
    _id: granularityId,
    source_company: companyId,
    granularity_key: `eip-call-${suffix}`,
    channel: "call",
    owner_label: "EIP Call",
    crm_label: "EIP Call",
    active: true,
    created_from: "test",
  });
  const source = await getGranotCrmSourceModel().create({
    crm_origin: `eip-call-${suffix}`,
    workspace_slug: `eip-call-${suffix}`,
    granot_label: label,
    normalized_granot_label: label.toLowerCase(),
    default_channel: "call",
    enabled: true,
    lifecycle_enabled: true,
    lifecycle_disposition: "source_scoped_lead",
    lead_created_policy: "link_only",
    lead_source_company: companyId,
    lifecycle_policy_version: "granot-lifecycle-source-policy-v1",
    lifecycle_routes: [
      {
        route_key: "call_any",
        lead_model: "CallLead",
        move_type: "any",
        source_granularity_id: granularityId,
      },
    ],
  });
  await Agent.create({
    _id: agentId,
    name: `EIP Agent ${suffix}`,
    normalized_name: `eip agent ${suffix}`,
    active: true,
    role: "agent",
    created_from: "test",
    granot_crm_username: username,
  });
  const linkCollection = mongoose.connection.db!.collection("rep_identity_links");
  const existingLinks = await mongoose.connection.db!.listCollections({ name: "rep_identity_links" }).toArray();
  if (existingLinks.length === 0) {
    await mongoose.connection.db!.createCollection("rep_identity_links");
  }
  await linkCollection.createIndex(
    { rc_account_id: 1, rc_extension_id: 1 },
    {
      name: "ril_extension_current_unique",
      unique: true,
      partialFilterExpression: { effective_to: null },
    },
  );
  await getRepIdentityLinkModel().create({
    _id: linkId,
    agent_id: agentId,
    agent_name_snapshot: `EIP Agent ${suffix}`,
    rc_account_id: `eip-acct-${suffix}`,
    rc_extension_id: `eip-ext-${suffix}`,
    role_kind: "sales_rep",
    status: "reviewed",
    effective_from: new Date("2026-01-01T00:00:00.000Z"),
    effective_to: null,
  });

  const seedLead = async (
    id: mongoose.Types.ObjectId,
    leadPhone: string,
    job?: { raw: string; normalized: string },
  ) => {
    await CallLead.create({
      _id: id,
      source_company: "not_provided",
      lead_source_company: companyId,
      source_granularity_id: granularityId,
      name: LIVE_NAME,
      email: LIVE_EMAIL,
      phone_number: leadPhone,
      normalized_phone_number: leadPhone,
      ingestion_origin: "ringcentral",
      quoted: false,
      domain_revision: 4,
      timestamp: capturedAt,
      ...(job
        ? { job_no: job.raw, normalized_job_no: job.normalized, granot_priority: "8" }
        : {}),
    });
  };

  try {
    await seedLead(freshId, freshPhone);
    await seedLead(quotedId, quotedPhone);
    await seedLead(conflictId, conflictPhone, {
      raw: storedConflictJob,
      normalized: normalizeJobNo(storedConflictJob)!,
    });
    const receiptsBefore = await getGranotObservationReceiptModel().countDocuments();
    const leadsBefore = await CallLead.countDocuments({ source_granularity_id: granularityId });
    const parsed = parseEstimatesInProcessHtml(
      estimatesHtml({
        label,
        user: username,
        rows: [
          { job: freshJob, phone: freshPhone, priority: "0" },
          { job: quotedJob, phone: quotedPhone, priority: "1" },
          { job: incomingConflictJob, phone: conflictPhone, priority: "1" },
          { job: unmatchedJob, phone: unmatchedPhone, priority: "1" },
        ],
      }),
    );
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.rowCount, 4);
    assert.equal(parsed.reportedTotal, 4);
    for (const source of parsed.sources) for (const row of source.sections.followUpEstimates) {
      row.collectedAt = capturedAt.toISOString();
      assert.equal(row.values.estimates_hold_reason, undefined);
      assert.equal(row.values.email, "granot@example.test");
      assert.equal(row.values.move_date, MOVE_DATE);
      assert.ok(row.values.job_no_annotation_evidence?.includes("FLAG"));
    }
    const plan = await assembleEstimatesPlan(parsed.sources, { runId });
    assert.equal(
      await getGranotObservationReceiptModel().countDocuments(),
      receiptsBefore,
      "preview writes no receipt",
    );

    const actionFor = (job: string) => {
      const action = plan.actions.find(
        (entry) => entry.lifecycle_apply?.granot_statement.job_no === job,
      );
      assert.ok(action?.lifecycle_apply, `missing sealed action for ${job}`);
      return action;
    };
    const freshAction = actionFor(freshJob);
    const quotedAction = actionFor(quotedJob);
    assert.equal("classification" in freshAction && freshAction.classification, "update", JSON.stringify("warnings" in freshAction ? freshAction.warnings : []));
    assert.equal("classification" in quotedAction && quotedAction.classification, "update");
    assert.equal(freshAction.collection_captured_at, capturedAt.toISOString());
    assert.deepEqual(freshAction.lifecycle_apply?.expected_target, { model: "CallLead", id: String(freshId) });
    const conflictAction = actionFor(incomingConflictJob), unmatchedAction = actionFor(unmatchedJob);
    assert.equal("classification" in conflictAction && conflictAction.classification, "conflict");
    assert.equal("classification" in unmatchedAction && unmatchedAction.classification, "no_match");
    assert.equal(freshAction.lifecycle_apply?.granot_statement.event_type, undefined);

    const apply = (action: typeof freshAction, flags = writeFlags) => applyScheduledLeadChange({
      action_id: action.action_id, lifecycle_apply: action.lifecycle_apply!, initiator, captured_at: capturedAt, request_id: runId,
    }, flags);
    const suppressed = await apply(freshAction, { ...writeFlags, lead_writes_enabled: false });
    assert.equal(suppressed.outcome, "policy_blocked");
    assert.equal(suppressed.decision_id, undefined);
    const untouched = await CallLead.findById(freshId).lean();
    assert.equal(untouched?.granot_priority, undefined);
    assert.equal(untouched?.job_no, undefined);
    assert.equal(untouched?.receiver_agent, undefined);
    assert.equal(untouched?.move_date, undefined);

    await getSalesIntelligenceJobModel().createIndexes();
    await getSalesOutreachSubjectModel().collection.insertOne({ _id: objectId(), lead_model: "CallLead", lead_id: freshId, status: "active" } as never);
    const cadenceJobs = () => getSalesIntelligenceJobModel().countDocuments({ subject_key: "outreach-lead:CallLead:" + freshId, stage: "outreach_lead_change" });
    const freshResult = await apply(freshAction);
    assert.equal(freshResult.outcome, "applied");
    assert.equal(freshResult.outreach_refresh_completed, true);
    assert.equal((await apply(freshAction)).decision_id, freshResult.decision_id);
    assert.equal(await getGranotObservationReceiptModel().countDocuments(), receiptsBefore);
    assert.equal(await cadenceJobs(), 1);
    const fresh = await CallLead.findById(freshId).lean();
    assert.equal(fresh?.job_no, freshJob);
    assert.equal(fresh?.normalized_job_no, normalizeJobNo(freshJob));
    assert.equal(fresh?.granot_priority, "0");
    assert.equal(String(fresh?.receiver_agent), String(agentId));
    assert.equal(fresh?.receiver_agent_source, "granot_username_match");
    assert.equal(fresh?.phone_number, freshPhone);
    assert.equal(fresh?.name, LIVE_NAME);
    assert.equal(fresh?.email, LIVE_EMAIL);
    assert.equal(fresh?.granot_contact_snapshot, undefined);
    assert.equal(fresh?.cubic_feet, undefined);
    assert.deepEqual(fresh?.move_date, STORED_MOVE_DATE);

    const sealed = { ...plan, actions: [quotedAction] };
    const checksum = computeChecksum({ checksum_version: 1, artifact_kind: "ingestion_plan", schema_version: 1, payload: sealed });
    await GranotAutomationRun.create({ _id: runId, schema_version: 3, status: "applying", operation: "estimates_in_process",
      workflow: "apply", initiator, collection_summary: { coverage: { complete: true } },
      request_snapshot: { auto_apply: true, scheduled_slot_key: runId, scheduled_coverage: { slotKey: runId } },
      expires_at: new Date(Date.now() + 60_000), plan_locked_at: new Date(), plan_snapshot: sealed, plan_checksum: checksum,
      approval: { approved_by: initiator, selected_action_ids: [quotedAction.action_id], plan_checksum: checksum } });
    const flags = { GRANOT_LIFECYCLE_PROCESSING_ENABLED: "true", GRANOT_LIFECYCLE_LEAD_WRITES_ENABLED: "true", GRANOT_LIFECYCLE_SHADOW_MODE: "false" };
    const savedFlags = Object.fromEntries(Object.keys(flags).map(k => [k, process.env[k]]));
    try {
      Object.assign(process.env, flags);
      const worker = await runGranotWorker();
      assert.equal(worker.run_id, runId);
      assert.equal(worker.status, "completed");
      const completed = await GranotAutomationRun.findById(runId).lean().orFail();
      assert.equal(completed.receipts[0]?.outcome, "applied");
      assert.equal(completed.receipts[0]?.outreach_refresh_completed, true);
      assert.equal(completed.receipts[0]?.scheduled_direct, true);
      const review = await reviewScheduledRun(mongoose.connection.db!, completed._id, new Date(+completed.expires_at + 1));
      assert.equal(review.status, "ready", "direct run can retire without a webhook receipt");
    } finally {
      for (const [key, value] of Object.entries(savedFlags)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    const quoted = await CallLead.findById(quotedId).lean();
    assert.equal(quoted?.granot_priority, "1");
    assert.equal(quoted?.job_no, quotedJob);
    assert.ok(quoted?.granot_contact_snapshot);
    assert.equal(quoted?.cubic_feet, 250);
    assert.deepEqual(quoted?.move_date, STORED_MOVE_DATE);
    assert.equal(quoted?.phone_number, quotedPhone);
    assert.equal(quoted?.name, "Granot Customer", "a qualified Granot row updates a Call Lead's current name");

    // Recollection has a new operation ID. Replaying the old key alone cannot prove convergence.
    const nextRun = objectId().toHexString();
    const collectedAgain = new Date(+capturedAt + 60_000);
    for (const source of parsed.sources) for (const row of source.sections.followUpEstimates) row.collectedAt = collectedAgain.toISOString();
    const repeat = await assembleEstimatesPlan(parsed.sources, { runId: nextRun });
    assert.equal(repeat.actions.filter(a => a.classification === "update").length, 0);
    const sourceItem = freshAction.lifecycle_apply!;
    const state = async () => ({
      revision: (await CallLead.findById(freshId).lean())?.domain_revision,
      receipts: await getGranotObservationReceiptModel().countDocuments(),
      observations: await mongoose.connection.db!.collection("granot_observations").countDocuments(),
      decisions: await getSynchronizationDecisionModel().countDocuments(),
      changes: await getEntityChangeModel().countDocuments(),
    });
    const baseline = await state();
    const next = (suffix: string, captured_at: Date, fields: Record<string, string>) => {
      const action_id = freshAction.action_id + suffix;
      return applyScheduledLeadChange({ request_id: nextRun, action_id, captured_at, initiator,
        lifecycle_apply: { ...sourceItem, operation_id: nextRun + ":" + action_id,
          granot_statement: { ...sourceItem.granot_statement, ...fields } } }, writeFlags);
    };
    assert.equal((await next("-repeat", collectedAgain, {})).outcome, "already_current");
    assert.equal((await next("-older", new Date(+capturedAt - 1), { prior: "2", priority: "2" })).outcome, "stale");
    assert.deepEqual(await state(), baseline);
    const dateOnly = await next("-date", collectedAgain, { move_date: "11/21/2026" });
    assert.equal(dateOnly.outcome, "applied");
    assert.equal(dateOnly.outreach_refresh_completed, true);
    assert.equal(await cadenceJobs(), 1, "date-only change and repeat leave cadence alone");
    assert.equal(await getGranotObservationReceiptModel().countDocuments(), receiptsBefore);

    const conflictResult = await apply(actionFor(incomingConflictJob));
    assert.equal(conflictResult.outcome, "unmatched");
    const conflict = await CallLead.findById(conflictId).lean();
    assert.equal(conflict?.job_no, storedConflictJob);
    assert.equal(conflict?.normalized_job_no, normalizeJobNo(storedConflictJob));
    assert.equal(conflict?.granot_priority, "8");
    assert.equal(conflict?.receiver_agent, undefined);

    const unmatchedResult = await apply(actionFor(unmatchedJob));
    assert.notEqual(unmatchedResult.outcome, "created");
    assert.notEqual(unmatchedResult.outcome, "applied");
    assert.equal(
      await CallLead.countDocuments({ normalized_phone_number: unmatchedPhone }),
      0,
    );
    assert.equal(
      await CallLead.countDocuments({ source_granularity_id: granularityId }),
      leadsBefore,
    );

    const changes = await getEntityChangeModel()
      .find({ "entity.id": String(freshId), "entity.model": "CallLead" })
      .lean();
    assert.ok(changes.length >= 1);
    const admissionChange = changes.find(
      (change) =>
        change.changed_paths.includes("granot_priority") &&
        change.changed_paths.includes("normalized_job_no") &&
        change.revision_before > 0,
    );
    assert.ok(admissionChange);
    const nominations = nominateLeadChanges(
      [
        {
          id: String(admissionChange._id),
          lead: { model: "CallLead", id: String(freshId) },
          revision_before: admissionChange.revision_before,
          revision_after: admissionChange.revision_after,
          applied_at: admissionChange.applied_at,
          changed_paths: admissionChange.changed_paths,
        },
      ],
      new Set(),
      false,
      true,
    );
    assert.deepEqual(
      nominations.map((row) => row.kind),
      ["admission"],
    );

    const [facts] = await mongoDeskSubjectStore.loadLeads(
      [{ model: "CallLead", id: String(freshId) }],
      null,
    );
    assert.ok(facts);
    const reviewed = await mongoDeskSubjectStore.reviewedRepIds(
      [String(agentId)],
      capturedAt,
      null,
    );
    assert.equal(reviewed.has(String(agentId)), true);
    const subject = buildSubjectFacts(
      facts,
      { kind: "review", reason: "priority_needs_review" },
      {
        as_of: capturedAt,
        decision_fingerprint: "eip-replica",
        reviewed_rep_ids: reviewed,
        contact_number_ids: [],
        priority_uncertain: false,
      },
    );
    assert.equal(subject.assigned_agent_id, String(agentId));
  } finally {
    await getSalesOutreachSubjectModel().deleteOne({ lead_id: freshId });
    await getSalesIntelligenceJobModel().deleteMany({ subject_key: "outreach-lead:CallLead:" + freshId });
    await GranotAutomationRun.deleteOne({ _id: runId });
    const leadIds = createdLeadIds;
    await CallLead.deleteMany({ _id: { $in: leadIds } });
    await Agent.deleteOne({ _id: agentId });
    await getRepIdentityLinkModel().deleteOne({ _id: linkId });
    await getGranotCrmSourceModel().deleteOne({ _id: source._id });
    await getLeadSourceGranularityModel().deleteOne({ _id: granularityId });
    await getLeadSourceCompanyModel().deleteOne({ _id: companyId });
    const db = mongoose.connection.db;
    if (db) {
      await db.collection("entity_changes").deleteMany({ "entity.id": { $in: leadIds } });
      await db.collection("granot_record_links").deleteMany({
        normalized_job_no: {
          $in: [freshJob, quotedJob, incomingConflictJob, storedConflictJob, unmatchedJob].map(
            (job) => normalizeJobNo(job),
          ),
        },
      });
      await db.collection("sheet_sync_jobs").deleteMany({
        entity_id: { $in: leadIds.map(String) },
      });
      await db.collection("domain_command_executions").deleteMany({
        "entity_refs.id": { $in: leadIds.map(String) },
      });
      await db.collection("synchronization_decisions").deleteMany({
        "target.id": { $in: leadIds.map(String) },
      });
      await db.collection("granot_observations").deleteMany({
        "identity.job_no_raw": {
          $in: [freshJob, quotedJob, incomingConflictJob, unmatchedJob],
        },
      });
      await db.collection("granot_observation_receipts").deleteMany({
        channel_operation_id: { $regex: `^${runId}:` },
      });
    }
  }
});
