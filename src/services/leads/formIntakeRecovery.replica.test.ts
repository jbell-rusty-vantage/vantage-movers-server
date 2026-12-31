import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { getMongoDatabaseName } from "../../config/domain";
import { getFormLeadModel } from "../../models/FormLead";
import { getLeadSourceCompanyModel } from "../../models/LeadSourceCompany";
import { getLeadSourceGranularityModel } from "../../models/LeadSourceGranularity";
import { createFormLeadSchema } from "../../validation/v1.validation";
import { connectMongo, withTransaction } from "../../db";
import { runExistingCreateFormLead, runExistingDeleteFormLead } from "../domainCommands/existingWrites";
import { beginFormLeadRemoval } from "./formLead.service";
import { createVantageApiSecretActor } from "../domainCommands/existingWriteContext";
import { ValidationError } from "../errors";
import { granotDeliveryStatus, deliverFormLead, drainGranotDeliveries, listGranotDeliveryIssues } from "../crm/formLeadDelivery";
import { getCapturedDailyOperationsFacts } from "../dailyOperations/testDailyOperationsSink";
import { consumeFormRecovery, createWebsiteFormWithRecovery, drainFormIntakes, type FormIntake } from "./formIntakeRecovery";

test("website forms, repeats included, reach Granot through failures and backfill one lead each", async (t) => {
  if (process.env.FORM_RECOVERY_REPLICA_TEST !== "true") return t.skip("requires an isolated loopback replica");
  assert.equal(process.env.MONGO_URI, "mongodb://127.0.0.1:27017/?directConnection=true");
  assert.match(getMongoDatabaseName(), /^testvantagemovers_formrecovery\d+$/);
  await connectMongo();
  t.after(() => mongoose.disconnect());
  const db = mongoose.connection.db!;
  assert.equal(db.databaseName, getMongoDatabaseName());
  const hello = await db.admin().command({ hello: 1 });
  assert.equal(hello.setName, "rs0");
  assert.equal(hello.primary, "127.0.0.1:27017");
  assert.equal(await db.collection("form_leads").countDocuments(), 0);
  assert.equal(await db.collection("lead_source_companies").countDocuments(), 0);
  const company = await getLeadSourceCompanyModel().create({
    company_slug: "top10_leads", name: "Top 10", owner_label: "Top 10", active: true, created_from: "test",
  });
  const granularity = await getLeadSourceGranularityModel().create({
    source_company: company._id, channel: "form", granularity_key: "top10_forms", owner_label: "Top10 Forms",
    crm_label: "Top10 Forms", active: true, activated_at: new Date(), created_from: "test",
  });
  company.default_form_granularity = granularity._id;
  company.default_form_granularity_key = granularity.granularity_key;
  await company.save();

  let posts = 0;
  let granotUp = true;
  let granotHolds: Promise<void> | undefined;
  const labels: (string | null)[] = [];
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.equal(new URL(String(url)).host, "lead.hellomoving.com");
    assert.equal(new URLSearchParams(String(init?.body)).get("leadno"), "");
    posts++;
    await granotHolds;
    if (!granotUp) throw new Error("timeout");
    labels.push(new URLSearchParams(String(init?.body)).get("label"));
    return new Response("1234,0,OK,1,1");
  });
  /** Submits a form, then lets its background work finish. Returns what the visitor was told. */
  const submit = async (intake: FormIntake) => {
    const background: Promise<unknown>[] = [];
    const outcome = await createWebsiteFormWithRecovery(intake, { keepAlive: (work) => { background.push(work); } });
    await Promise.all(background);
    return outcome;
  };
  const form = (i: number): FormIntake => {
    const id = String(new mongoose.Types.ObjectId());
    const actor = createVantageApiSecretActor(id);
    return {
      data: createFormLeadSchema.parse({
        source_company: "top10_leads", source_company_site: "vantagemoves.com/top10", post_to_granot: true,
        name: "Recovery Test", email: "recovery" + i + "@example.com", phone_number: "202555019" + i,
        pickup_zip: "10001", destination_zip: "94105", move_size: "Studio", sms_consent: false,
      }),
      context: { command_id: id, idempotency_key: id, payload_checksum: "1".repeat(64),
        actor, initiator: actor, provenance: { origin: "vantage_admin", source_receipt_id: null, run_id: null, source_connection_key: null } },
    };
  };
  for (const [i, offline] of [false, true].entries()) {
    const intake = form(i);
    const id = new mongoose.Types.ObjectId(intake.context.command_id);
    if (offline) {
      await consumeFormRecovery({ kind: "backfill", intake, evidence: { status: "synced", response: "5678,0,OK,1,1" } });
    } else {
      const result = await createWebsiteFormWithRecovery(intake, { create: async () => { throw new Error("simulate transaction failure"); } });
      assert.equal(result.kind, "queued");
      assert.equal(posts, 1, "Granot receives the quote even before the lead can be materialized");
    }
    assert.equal(await getFormLeadModel().countDocuments({ _id: id }), 0);
    await drainFormIntakes();
    const lead = await getFormLeadModel().findById(id).orFail();
    assert.equal(lead.ref_no, "");
    assert.equal((await granotDeliveryStatus(id)).status, "synced");
    assert.equal((await createWebsiteFormWithRecovery(intake)).kind, "created");
    await Promise.all([deliverFormLead(lead, "Top10 Forms"), deliverFormLead(lead, "Top10 Forms")]);
    assert.equal(await getFormLeadModel().countDocuments({ _id: id }), 1);
    assert.equal(posts, 1);
  }
  assert.equal(await db.collection("form_intake_recovery").countDocuments(), 0);

  // A repeat of the first customer is flagged Duplicate and still posts. A timeout is sent again.
  const deliveryRows = db.collection("form_lead_granot_deliveries");
  const dueNow = () => deliveryRows.updateMany({ status: "pending" }, { $set: { due_at: new Date(0) } });
  granotUp = false;
  const repeat = await submit(form(0));
  assert.ok(repeat.kind === "created");
  assert.equal(repeat.data.lead.duplicate, true);
  assert.equal(repeat.data.lead.post_to_granot, true);
  assert.equal(repeat.data.crm_sync_status, "pending");
  granotUp = true;
  await dueNow();
  await drainGranotDeliveries();
  assert.equal((await granotDeliveryStatus(repeat.data.lead._id)).status, "synced");

  // Daily Operations hears about a lead only once retries run out, never about one that got through.
  const crmFailures = () => getCapturedDailyOperationsFacts()
    .filter(({ input }) => input.kind === "exception.crm_failed").map(({ input }) => input.entity_id);
  assert.deepEqual(crmFailures(), []);
  granotUp = false;
  const lost = await submit(form(6));
  assert.ok(lost.kind === "created");
  await deliveryRows.updateOne({ _id: lost.data.lead._id }, { $set: { attempts: 7, due_at: new Date(0) } });
  await drainGranotDeliveries();
  assert.equal((await granotDeliveryStatus(lost.data.lead._id)).status, "review");
  assert.deepEqual(crmFailures(), [String(lost.data.lead._id)]);
  await deliveryRows.deleteOne({ _id: lost.data.lead._id });
  granotUp = true;

  // A send interrupted after its claim is sent again.
  await deliveryRows.updateOne({ _id: repeat.data.lead._id }, { $set: { status: "sending", updatedAt: new Date(0) } });
  await drainGranotDeliveries();
  assert.equal((await granotDeliveryStatus(repeat.data.lead._id)).status, "synced");

  // The visitor is answered while Granot is still thinking. A retry of that request, and the
  // five-minute drain, both meet the same claim: one lead, one post.
  let release = () => {};
  granotHolds = new Promise((resolve) => { release = resolve; });
  const background: Promise<unknown>[] = [];
  const keepAlive = (work: Promise<unknown>) => { background.push(work); };
  const slow = form(7);
  const postsBefore = posts;
  const answered = await createWebsiteFormWithRecovery(slow, { keepAlive });
  assert.ok(answered.kind === "created");
  assert.equal(answered.data.crm_sync_status, "pending");
  assert.notEqual((await granotDeliveryStatus(answered.data.lead._id)).status, "synced");
  while (posts === postsBefore) await new Promise((resolve) => setTimeout(resolve, 10));
  const retried = await createWebsiteFormWithRecovery(slow, { keepAlive });
  assert.ok(retried.kind === "created");
  assert.equal(String(retried.data.lead._id), String(answered.data.lead._id));
  await drainGranotDeliveries();
  release();
  await Promise.all(background);
  granotHolds = undefined;
  assert.equal(background.length, 1);
  assert.equal(posts, postsBefore + 1);
  assert.equal((await granotDeliveryStatus(answered.data.lead._id)).status, "synced");

  // The instance dies before its background work starts: the drain delivers the saved lead.
  const orphan = await createWebsiteFormWithRecovery(form(8), { create: (intake) =>
    runExistingCreateFormLead({ ...intake, intakeLeadId: new mongoose.Types.ObjectId(intake.context.command_id), runInBackground: () => {} }) });
  assert.ok(orphan.kind === "created");
  assert.equal((await granotDeliveryStatus(orphan.data.lead._id)).status, "pending");
  await drainGranotDeliveries();
  assert.equal((await granotDeliveryStatus(orphan.data.lead._id)).status, "synced");

  // Deleting a lead closes its send. Every step that may still be running finds it closed and stops.
  const since = new Date(Date.now() - 60_000);
  const status = async (id: mongoose.Types.ObjectId) => (await granotDeliveryStatus(id)).status;
  const save = async (i: number) => {
    const intake = form(i);
    let finish: () => Promise<unknown> = async () => {};
    const saved = await createWebsiteFormWithRecovery(intake, { create: (kept) => runExistingCreateFormLead({
      ...kept, intakeLeadId: new mongoose.Types.ObjectId(kept.context.command_id), runInBackground: (work) => { finish = work; },
    }) });
    assert.ok(saved.kind === "created");
    return { intake, lead: saved.data.lead, id: saved.data.lead._id, finish: () => finish() };
  };
  const remove = (id: mongoose.Types.ObjectId) => {
    const request = String(new mongoose.Types.ObjectId());
    const actor = createVantageApiSecretActor(request);
    return runExistingDeleteFormLead({ lead_id: String(id), cascade: false, context: {
      command_id: request, idempotency_key: request, payload_checksum: "2".repeat(64), actor, initiator: actor,
      provenance: { origin: "vantage_admin", source_receipt_id: null, run_id: null, source_connection_key: null } } });
  };
  process.env.SHEET_SYNC_MODE = "queued"; // As in production: a delete leaves a tombstone and never calls Google here.
  const factsBefore = crmFailures().length;
  const postsBeforeDeletes = posts;

  // Deleted before its background send starts: never sent, and not mistaken for a Mongo outage.
  const early = await save(1);
  await remove(early.id);
  assert.equal((await early.finish() as { crm_sync_status: string }).crm_sync_status, "closed");
  assert.equal(posts, postsBeforeDeletes);

  // A leftover recovery receipt, or a late backfill, for a deleted lead neither sends it nor alerts.
  await consumeFormRecovery({ kind: "backfill", intake: early.intake, evidence: { status: "synced", response: "1,0,OK,1,1" } });
  await drainFormIntakes();
  assert.equal(await db.collection("form_intake_recovery").countDocuments(), 0);
  assert.equal(await status(early.id), "closed");
  assert.equal(posts, postsBeforeDeletes);

  // Deleted while Granot is answering the last attempt, which then times out.
  const during = await save(2);
  await deliveryRows.updateOne({ _id: during.id }, { $set: { attempts: 7 } });
  granotUp = false;
  granotHolds = new Promise((resolve) => { release = resolve; });
  const sending = during.finish();
  while (posts === postsBeforeDeletes) await new Promise((resolve) => setTimeout(resolve, 10));
  await remove(during.id);
  release();
  await sending;
  granotHolds = undefined;
  assert.equal(await status(during.id), "closed");
  assert.equal(crmFailures().length, factsBefore);

  // A delete that rolls back leaves the send alone, and so does deleting somebody else's lead.
  const kept = await save(3);
  await assert.rejects(withTransaction(async (session) => {
    await beginFormLeadRemoval(String(kept.id), false, { session, now: new Date() });
    throw new Error("simulate a failed delete");
  }), /simulate a failed delete/);
  assert.equal(await status(kept.id), "pending");
  granotUp = true;
  await drainGranotDeliveries();
  assert.equal(await status(kept.id), "synced");
  assert.deepEqual(await listGranotDeliveryIssues(since), []);

  // Genuine alerts survive: a send that already needed a person, and a lead that vanished without a delete.
  const stopped = await save(4);
  await deliveryRows.updateOne({ _id: stopped.id }, { $set: { status: "review" } });
  await remove(stopped.id);
  const vanished = mongoose.Types.ObjectId.createFromTime(Date.now() / 1000 - 25 * 3600);
  await deliveryRows.insertOne({ _id: vanished, status: "pending", due_at: new Date(0), attempts: 1 });
  await drainGranotDeliveries();
  assert.deepEqual((await listGranotDeliveryIssues(since)).map((issue) => [issue.id, issue.problem]).sort(),
    [[String(stopped.id), "unconfirmed"], [String(vanished), "unconfirmed"]].sort());
  await deliveryRows.deleteMany({ _id: { $in: [stopped.id, vanished] } });

  // A create that can never succeed keeps retrying Granot from its receipt, then waits for a person.
  const refusedForm = form(5);
  granotUp = false;
  await getLeadSourceCompanyModel().updateOne({ _id: company._id }, { $set: { active: false } });
  const parked = await createWebsiteFormWithRecovery(refusedForm, { create: async () => { throw new ValidationError("inactive source"); } });
  assert.equal(parked.kind, "queued");
  const refusedId = new mongoose.Types.ObjectId(refusedForm.context.command_id);
  assert.equal((await granotDeliveryStatus(refusedId)).status, "pending");
  granotUp = true;
  await drainFormIntakes();
  assert.equal((await granotDeliveryStatus(refusedId)).status, "synced");
  assert.equal(await getFormLeadModel().countDocuments({ _id: refusedId }), 0);
  assert.equal((await db.collection<{ _id: string; status?: string }>("form_intake_recovery").findOne({ _id: String(refusedId) }))?.status, "review");
  assert.deepEqual([...new Set(labels)], ["Top10 Forms"]);
  await db.collection("form_intake_recovery").deleteMany({});

  // Alert list: only leads that need a person, never synced or still retrying ones.
  const before = new Date(since.getTime() - 60_000);
  assert.deepEqual(await listGranotDeliveryIssues(since), []);
  const [lead] = await getFormLeadModel().find();
  const id = () => new mongoose.Types.ObjectId();
  const refused = lead!._id, unconfirmed = id(), intake = String(id()), now = new Date();
  await db.collection("form_lead_granot_deliveries").updateOne({ _id: refused }, { $set: { status: "failed", response: "0,1,BAD ZIP", updatedAt: now } });
  await db.collection("form_lead_granot_deliveries").insertMany([
    { _id: unconfirmed, status: "review", response: "", updatedAt: now },
    { _id: id(), status: "pending", updatedAt: now },
    { _id: id(), status: "failed", updatedAt: before },
  ]);
  await db.collection<{ _id: string }>("form_intake_recovery").insertOne({ _id: intake, status: "review", updatedAt: now, intake: { data: { source_company: "tbm_leads", phone_number: "2025550123" } } } as never);
  const issues = await listGranotDeliveryIssues(since);
  assert.deepEqual(issues.map((issue) => [issue.id, issue.lead_id, issue.problem, issue.source, issue.detail]).sort(), [
    [String(refused), String(refused), "refused", "Top10 Forms", "0,1,BAD ZIP"],
    [String(unconfirmed), null, "unconfirmed", null, ""],
    ["intake:" + intake, null, "not_saved", "tbm_leads", ""],
  ].sort());
  assert.doesNotMatch(JSON.stringify(issues), /2025550/);
});
