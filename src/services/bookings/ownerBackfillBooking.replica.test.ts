import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import mongoose from "mongoose";
import { getMongoDatabaseName } from "../../config/domain/runtime";
import { connectMongo } from "../../db";
import { BookedLead } from "../../models/BookedLead";
import { BookingLeadReconciliationCase } from "../../models/BookingLeadReconciliationCase";
import { CancelledLead } from "../../models/CancelledLead";
import { DomainCommandExecution } from "../../models/DomainCommandExecution";
import { getEntityChangeModel } from "../../models/EntityChange";
import { SheetSyncJob } from "../../models/SheetSyncJob";
import { newObjectIdHex, toObjectId } from "../../utils/objectId";
import { createVantageApiSecretActor } from "../domainCommands/existingWriteContext";
import {
  runExistingCreateCancellation,
  runExistingDeleteBookedLead,
  runExistingUpdateBookedLead,
  runOwnerBackfillBooking,
} from "../domainCommands/existingWrites";
import type { CanonicalCommandContext } from "../domainCommands/types";
import type { DurableActor } from "../durableWork/types";

const seeded: Array<{ collection: string; id: mongoose.Types.ObjectId }> = [];
const createdIds = new Set<string>();
const tag = `b3-${Date.now().toString(36)}`;
const base = 9_000_000 + (Date.now() % 900_000);
const jobs = { leadless: `P${base}`, referral: `P${base + 1}` };
const digits = Object.values(jobs).map((j) => j.slice(1));
const previousSheetSyncMode = process.env.SHEET_SYNC_MODE;
let sheetSyncClaimed = false;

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
  if (!sheetSyncClaimed) {
    process.env.SHEET_SYNC_MODE = "queued";
    sheetSyncClaimed = true;
  }
  return true;
}

after(async () => {
  if (sheetSyncClaimed) {
    if (previousSheetSyncMode === undefined) delete process.env.SHEET_SYNC_MODE;
    else process.env.SHEET_SYNC_MODE = previousSheetSyncMode;
  }
  if (mongoose.connection.readyState === 1) {
    const db = mongoose.connection.db!;
    const cancellations = await CancelledLead.find({ job_no: { $in: Object.values(jobs) } }).select("_id").lean();
    const bookingIds = [...createdIds, ...cancellations.map((c) => String(c._id))];
    await Promise.all([
      BookedLead.deleteMany({ job_digits: { $in: digits } }),
      CancelledLead.deleteMany({ job_no: { $in: Object.values(jobs) } }),
      SheetSyncJob.deleteMany({ entity_id: { $in: bookingIds } }),
      DomainCommandExecution.deleteMany({ idempotency_key: { $regex: `^${tag}` } }),
      getEntityChangeModel().collection.deleteMany({ "provenance.request_id": { $regex: `^${tag}` } }),
      ...seeded.map((s) => db.collection(s.collection).deleteOne({ _id: s.id })),
    ]);
  }
  await mongoose.disconnect().catch(() => undefined);
});

async function seed(collection: string, doc: Record<string, unknown>) {
  const id = toObjectId(newObjectIdHex());
  await mongoose.connection.db!.collection(collection).insertOne({ _id: id, ...doc });
  seeded.push({ collection, id });
  return id;
}

const owner: DurableActor = {
  actor_type: "owner", actor_role: "owner", actor_id: `${tag}-owner`, actor_label: "Owner", request_id: `${tag}-req`, origin: "vantage_admin",
};

function context(key: string, actor: DurableActor = owner, checksum = key): CanonicalCommandContext {
  return {
    command_id: newObjectIdHex(),
    idempotency_key: `${tag}:${key}`,
    payload_checksum: createHash("sha256").update(checksum).digest("hex"),
    actor: { ...actor, request_id: `${tag}-${key}` },
    initiator: { ...actor, request_id: `${tag}-${key}` },
    provenance: { origin: "vantage_admin", run_id: null, source_receipt_id: null, source_connection_key: null },
  };
}

// The backfill writer: former agents and merchants, the Owner's own time and source label, no
// intake case, replay-safe, refuses a second booking on the same job digits and non-Owner actors.
// Its no-lead bookings then edit, cancel as a refund and delete (rollback) through the normal
// booking-keyed commands (B2 had no replica proof yet).
test("owner backfill booking: create, replay, refusals, then edit, refund and rollback", async (t) => {
  if (!(await replicaReady(t))) return;
  const agentName = `B3 Former ${tag}`;
  const merchantName = `B3 Pay ${tag}`;
  await seed("agents", { name: agentName, normalized_name: agentName.toLowerCase(), active: false, role: "agent", created_from: "booked_lead" });
  await seed("merchants", { name: merchantName, normalized_name: merchantName.toLowerCase(), active: false, created_from: "admin" });
  const companyId = await seed("lead_source_companies", { company_slug: `b3_${tag.replace(/-/g, "_")}`, name: "B3 Co", owner_label: "B3", active: true });
  const granularityId = await seed("lead_source_granularities", {
    source_company: companyId, granularity_key: `b3_forms_${tag}`, channel: "form", owner_label: "B3 Forms", crm_label: "B3 Forms", active: false, priority: 0,
  });

  const payload = {
    job_no: jobs.leadless, book_date: "2026-05-04", owner_timestamp: "2026-05-04T10:42:52", customer_name: "Pat Backfill",
    agent_allocations: [{ agent_name: agentName, binder_amount: 900 }], deposit_amount: 2500, merchant: merchantName,
    referral: false, source_granularity_id: String(granularityId), local: "long_distance",
    provenance: { owner_sheet: "1jjqfDB6", owner_rows: [812], plan_checksum: "a".repeat(64), batch: 1 },
  };
  const created = await runOwnerBackfillBooking({ data: payload, context: context("create") });
  createdIds.add(created.booking_id!);
  assert.equal(created.command.status, "applied");
  const booking = await BookedLead.findById(created.booking_id).lean();
  assert.ok(booking);
  assert.equal(booking.booking_origin, "owner_backfill");
  assert.equal(booking.is_leadless_booking, true);
  assert.equal(booking.job_digits, String(base));
  assert.equal(booking.source, `b3_${tag.replace(/-/g, "_")}`);
  assert.equal(booking.source_granularity?.label, "B3 Forms");
  assert.equal(booking.source_granularity?.basis, "owner_sheet");
  assert.equal(booking.timestamp.toISOString(), "2026-05-04T10:42:52.000Z");
  assert.equal(booking.merchant, merchantName);
  assert.equal(booking.total_binder_amount, 900);
  assert.equal(booking.over_2000, true);
  assert.deepEqual(booking.provenance?.owner_rows, [812]);
  assert.equal(await BookingLeadReconciliationCase.countDocuments({ booking: booking._id }), 0);
  assert.equal(await SheetSyncJob.countDocuments({ entity_id: String(booking._id), resource: "booked_lead" }), 1);
  assert.equal((await mongoose.connection.db!.collection("agents").findOne({ name: agentName }))?.active, false);

  const replay = await runOwnerBackfillBooking({ data: payload, context: context("create") });
  assert.equal(replay.command.status, "already_applied");
  assert.equal(replay.booking_id, created.booking_id);
  await assert.rejects(
    runOwnerBackfillBooking({ data: { ...payload, job_no: String(base) }, context: context("same-digits") }),
    /already holds job/,
  );
  await assert.rejects(
    runOwnerBackfillBooking({ data: { ...payload, job_no: jobs.referral }, context: context("system", createVantageApiSecretActor(`${tag}-sys`)) }),
    /Owner or Admin/,
  );

  const referral = await runOwnerBackfillBooking({
    data: { ...payload, job_no: jobs.referral, referral: true, source_granularity_id: undefined },
    context: context("referral"),
  });
  createdIds.add(referral.booking_id!);
  const referralBooking = await BookedLead.findById(referral.booking_id).lean();
  assert.equal(referralBooking?.is_referral_booking, true);
  assert.equal(referralBooking?.source, "referral");
  assert.equal(referralBooking?.source_granularity?.label, "Referral");

  await runExistingUpdateBookedLead({ booking_id: created.booking_id!, patch: { deposit_amount: 2600 }, context: context("edit") });
  assert.equal((await BookedLead.findById(created.booking_id).lean())?.deposit_amount, 2600);

  // Owner overrides on the normal booking update: a former agent only with the flag, and one of our source labels.
  const formerName = `B8 Former ${tag}`;
  await seed("agents", { name: formerName, normalized_name: formerName.toLowerCase(), active: false, role: "agent", created_from: "booked_lead" });
  const otherCompany = await seed("lead_source_companies", { company_slug: `b8_${tag.replace(/-/g, "_")}`, name: "B8 Co", owner_label: "B8", active: true });
  const otherLabel = `B8 Inbounds ${tag}`;
  await seed("lead_source_granularities", {
    source_company: otherCompany, granularity_key: `b8_calls_${tag}`, channel: "call", owner_label: otherLabel, crm_label: otherLabel, active: true, priority: 0,
  });
  const update = (key: string, patch: Record<string, unknown>, booking_id = created.booking_id!) => runExistingUpdateBookedLead({ booking_id, patch, context: context(key) });
  const agents = { agent_allocation_mode: "replace", agent_allocations: [{ agent_name: formerName, binder_amount: 950 }], total_binder_amount: 950 };
  await assert.rejects(update("former-refused", agents), /Unknown or inactive agent/);
  await update("former", { ...agents, allow_former_agents: true });
  await assert.rejects(update("label-unknown", { source_granularity_label: "No Such Source" }), /Unknown source/);
  await assert.rejects(update("label-referral", { source_granularity_label: otherLabel }, referral.booking_id!), /keeps its Referral source/);
  await update("label", { source_granularity_label: otherLabel });
  const overridden = await BookedLead.findById(created.booking_id).lean();
  assert.deepEqual(
    [overridden?.agent_allocations.map((a) => [a.agent_name_snapshot, a.binder_amount]), overridden?.total_binder_amount, overridden?.source, overridden?.source_granularity?.label, overridden?.source_granularity?.basis],
    [[[formerName, 950]], 950, `b8_${tag.replace(/-/g, "_")}`, otherLabel, "owner_override"],
  );
  assert.equal((await mongoose.connection.db!.collection("agents").findOne({ name: formerName }))?.active, false);
  const recorded = await getEntityChangeModel().collection.find({ "entity.id": created.booking_id }).toArray();
  assert.ok(JSON.stringify(recorded).includes("source_granularity"), "the override is in the booking's change history");
  const revision = overridden?.domain_revision;
  await update("label-again", { source_granularity_label: otherLabel });
  assert.equal((await BookedLead.findById(created.booking_id).lean())?.domain_revision, revision, "the same source again changes nothing");

  await runExistingCreateCancellation({
    data: {
      booked_lead: created.booking_id, cancel_date: "2026-05-20", refund_amount: 2600, reason: "Refunded", kind: "refund",
      provenance: { source: "owner_refunds", owner_row: 99, plan_checksum: "a".repeat(64) },
    },
    context: context("refund"),
  });
  const cancellation = await CancelledLead.findOne({ booked_lead: created.booking_id }).lean();
  assert.equal(cancellation?.kind, "refund");
  assert.equal(cancellation?.provenance?.owner_row, 99);

  await runExistingDeleteBookedLead({ booking_id: created.booking_id!, cascade: true, context: context("rollback") });
  assert.equal(await BookedLead.countDocuments({ _id: created.booking_id }), 0);
  assert.equal(await CancelledLead.countDocuments({ booked_lead: created.booking_id }), 0);
});
