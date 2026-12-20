import assert from "node:assert/strict";
import { after, test } from "node:test";
import mongoose from "mongoose";
import { toObjectId } from "../../utils/objectId";
import { GRANOT_LIFECYCLE_FLAG_DEFAULTS } from "../../config/domain/granotLifecycle";
import { getMongoDatabaseName } from "../../config/domain/runtime";
import { connectMongo } from "../../db";
import { Agent } from "../../models/Agent";
import { BookedLead } from "../../models/BookedLead";
import { getCallLeadModel } from "../../models/CallLead";
import { DomainCommandExecution } from "../../models/DomainCommandExecution";
import { getEntityChangeModel } from "../../models/EntityChange";
import { getFormLeadModel } from "../../models/FormLead";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import { normalizeJobNo } from "../bookings/bookingIdentity";
import { moveBookingToOriginalForm } from "./moveBookingToOriginalForm";

// Form–Call sibling pair, second Granot job (Owner 2026-12-19; docs/knowledge/lead-lifecycle/form-call-siblings.md).
const seeded = new Set<string>();
const suffix = Date.now().toString(36).toUpperCase();
const COMMAND = "moveBookingToOriginalForm";
const FLAGS = { flags: { ...GRANOT_LIFECYCLE_FLAG_DEFAULTS, booking_commands_enabled: true } };

async function replicaReady(t: { skip: (reason: string) => void }) {
  if (process.env.GRANOT_LIFECYCLE_REPLICA_TESTS !== "true") {
    t.skip("Replica-set proof is opt-in via GRANOT_LIFECYCLE_REPLICA_TESTS=true.");
    return false;
  }
  if (!/^testvantagemovers(?:_[a-z0-9]+)?$/i.test(getMongoDatabaseName())) {
    t.skip("Replica-set proof requires TEST_MODE=true before process start.");
    return false;
  }
  await connectMongo();
  const hello = await mongoose.connection.db?.admin().command({ hello: 1 });
  if (!hello?.setName) {
    t.skip("Connected Mongo is not a replica set.");
    return false;
  }
  return true;
}

after(async () => {
  if (mongoose.connection.readyState === 1) {
    const ids = [...seeded].map((value) => toObjectId(value));
    await Promise.all([
      BookedLead.deleteMany({ _id: { $in: ids } }),
      getFormLeadModel().collection.deleteMany({ _id: { $in: ids } }),
      getCallLeadModel().collection.deleteMany({ _id: { $in: ids } }),
      Agent.deleteMany({ _id: { $in: ids } }),
      DomainCommandExecution.deleteMany({ command_name: COMMAND }),
      getEntityChangeModel().collection.deleteMany({ command_name: COMMAND }),
      SheetSyncJob.deleteMany({ entity_id: { $in: [...seeded] } }),
    ]);
  }
  await mongoose.disconnect().catch(() => undefined);
});

function id() {
  const value = new mongoose.Types.ObjectId();
  seeded.add(String(value));
  return value;
}

const owner = {
  actor_type: "owner" as const, actor_id: "fcs-owner", actor_label: "fcs-owner@example.invalid",
  actor_role: "owner" as const, request_id: "fcs-move", origin: "vantage_admin" as const,
};

/** Form job A, a qualified Form Fill Call holding job A+1 on the same phone and company, and the sale filed on the Call. */
async function seedPairBookedOnCall() {
  const company = id();
  const agentId = id();
  const formId = id();
  const callId = id();
  const bookingId = id();
  const phone = `555${suffix.slice(-7).replace(/\D/g, "7").padStart(7, "7")}`;
  const jobA = `FCS${suffix}1`;
  const jobB = `FCS${suffix}2`;
  const createdAt = new Date();
  await Agent.create({ _id: agentId, name: "Pair Agent", normalized_name: `pair-agent-${String(agentId)}`, active: true });
  await getFormLeadModel().collection.insertOne({
    _id: formId, timestamp: createdAt, createdAt, updatedAt: createdAt, name: "Pair Customer", phone_number: phone,
    normalized_phone_number: phone, lead_source_company: company, source_company: "tbm_leads", job_no: jobA,
    normalized_job_no: normalizeJobNo(jobA), duplicate: false, over_2000: false, over_4000: false, domain_revision: 0,
  });
  await getCallLeadModel().collection.insertOne({
    _id: callId, timestamp: createdAt, createdAt, updatedAt: createdAt, phone_number: phone, normalized_phone_number: phone,
    lead_source_company: company, source_company: "tbm_leads", job_no: jobB, normalized_job_no: normalizeJobNo(jobB),
    form_fill: true, duplicate: false, booked: bookingId, over_2000: true, over_4000: false, cpl: 0, domain_revision: 0,
    ringcentral: { call_log_id: `fcs-${suffix}`, duration_seconds: 130, ingestion_source: "call_log_sync",
      qualification_reason: "call_log_inbound_target_answered_over_120s" },
  });
  await BookedLead.collection.insertOne({
    _id: bookingId, timestamp: createdAt, book_date: new Date("2026-12-18T00:00:00.000Z"), job_no: jobB,
    normalized_job_no: normalizeJobNo(jobB), lead_ref: callId, lead_model: "CallLead",
    agent_allocations: [{ agent: agentId, agent_name_snapshot: "Pair Agent", binder_amount: 3000 }],
    total_binder_amount: 3000, deposit_amount: 2500, merchant: "Cash", source: "tbm_leads",
    is_referral_booking: false, is_leadless_booking: false, over_2000: true, over_4000: false, domain_revision: 0,
  });
  return { formId: String(formId), callId: String(callId), bookingId: String(bookingId), jobA: normalizeJobNo(jobA)! };
}

test("Move to the original Form credits the Form once, keeps the Call as evidence and replays without a second sale", async (t) => {
  if (!await replicaReady(t)) return;
  const fixture = await seedPairBookedOnCall();
  const depositsBefore = await BookedLead.countDocuments({ _id: toObjectId(fixture.bookingId) });

  const result = await moveBookingToOriginalForm({
    booking_id: fixture.bookingId, expected_booking_revision: 0, reason: "Same customer, rep opened a second Granot job",
    idempotency_key: `fcs-move-${suffix}`, owner,
  }, FLAGS);
  assert.equal(result.outcome, "moved");
  assert.equal(result.form_lead_id, fixture.formId);

  const booking = await BookedLead.findById(fixture.bookingId).lean();
  assert.equal(String(booking?.lead_ref), fixture.formId);
  assert.equal(booking?.lead_model, "FormLead");
  assert.equal(String(booking?.closing_call_ref), fixture.callId);
  assert.deepEqual(booking?.linked_job_nos, [fixture.jobA]);
  assert.equal(booking?.pair_resolution?.via, "move_to_original_form");
  assert.equal(booking?.deposit_amount, 2500);

  const form = await getFormLeadModel().findById(fixture.formId).lean();
  const call = await getCallLeadModel().findById(fixture.callId).lean();
  assert.equal(String(form?.booked), fixture.bookingId);
  assert.equal(form?.over_2000, true);
  assert.equal(call?.booked, undefined, "the Call never keeps `booked`: one booked Lead");
  assert.equal(String(call?.booked_via), fixture.bookingId);
  assert.equal(call?.over_2000, false);
  assert.equal(String(call?.granot_form_sibling?.form_lead_id), fixture.formId);

  // One Booking, one booked Lead: lead counts and deposit totals see the sale once.
  assert.equal(await BookedLead.countDocuments({ _id: toObjectId(fixture.bookingId) }), depositsBefore);
  const bookedLeads = await getFormLeadModel().countDocuments({ booked: toObjectId(fixture.bookingId) })
    + await getCallLeadModel().countDocuments({ booked: toObjectId(fixture.bookingId) });
  assert.equal(bookedLeads, 1);
  assert.equal(await getEntityChangeModel().countDocuments({ command_name: COMMAND }), 3);
  assert.ok(await SheetSyncJob.exists({ entity_id: fixture.callId }), "the Duplicate Calls row is re-synced");

  const replay = await moveBookingToOriginalForm({
    booking_id: fixture.bookingId, expected_booking_revision: 0, reason: "Same customer, rep opened a second Granot job",
    idempotency_key: `fcs-move-${suffix}`, owner,
  }, FLAGS);
  assert.equal(replay.replayed, true);
  const again = await moveBookingToOriginalForm({
    booking_id: fixture.bookingId, expected_booking_revision: 1, idempotency_key: `fcs-move-${suffix}-again`, owner,
  }, FLAGS);
  assert.equal(again.outcome, "already_satisfied");
});
