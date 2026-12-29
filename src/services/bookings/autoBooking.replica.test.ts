import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { getMongoDatabaseName } from "../../config/domain/runtime";
import { connectMongo, withTransaction } from "../../db";
import { Agent } from "../../models/Agent";
import { BookedLead } from "../../models/BookedLead";
import { BookingLeadReconciliationCase } from "../../models/BookingLeadReconciliationCase";
import { getCallLeadModel } from "../../models/CallLead";
import { Customer } from "../../models/Customer";
import { getFormLeadModel } from "../../models/FormLead";
import { getLeadSourceCompanyModel } from "../../models/LeadSourceCompany";
import { getLeadSourceGranularityModel } from "../../models/LeadSourceGranularity";
import { Merchant } from "../../models/Merchant";
import { createBookedLeadFromSourceSchema, type CreateAutoBookingInput } from "../../validation/v1.validation";
import { createVantageApiSecretActor } from "../domainCommands/existingWriteContext";
import { runExistingCreateBookedLeadFromSource, runExistingUpdateBookedLead } from "../domainCommands/existingWrites";
import type { CanonicalCommandContext } from "../domainCommands/types";
import { createAutoBookingInTransaction, type LeadResult } from "./autoBooking.service";
import { suggestLeadsForBooking } from "./bookingLeadLookup";
import { NewBookingRefusedError } from "./newBookingGuard";

/**
 * The Owner's booking form on a real replica: every lead problem still saves the booking, and no lead is ever
 * created. Opt-in like `bookingJobNumber.replica.test.ts`; the isolated database is dropped afterwards.
 */
const ISOLATED_DB = /^testvantagemovers_[a-z0-9]+$/i;
const AGENT = "Auto Replica Agent";
const MERCHANT = "Elavon CC";
let ready = false;
let seq = 0;

before(async () => {
  if (process.env.GRANOT_LIFECYCLE_REPLICA_TESTS !== "true" || !ISOLATED_DB.test(getMongoDatabaseName())) return;
  await connectMongo();
  const hello = await mongoose.connection.db?.admin().command({ hello: 1 });
  if (!hello?.setName || !ISOLATED_DB.test(mongoose.connection.db?.databaseName ?? "")) return;
  await Agent.create({ name: AGENT, normalized_name: AGENT.toLowerCase(), active: true });
  await Merchant.create({ name: MERCHANT, normalized_name: MERCHANT.toLowerCase(), active: true });
  const company = await getLeadSourceCompanyModel().create({
    company_slug: "top10_leads", name: "Top10", owner_label: "Top10", active: true, created_from: "test",
  });
  await getLeadSourceGranularityModel().create({
    source_company: company._id, granularity_key: "top10_inbounds", channel: "call",
    owner_label: "Top10 Inbounds", crm_label: "Top10 Inbounds", active: true, created_from: "test",
  });
  ready = true;
});

after(async () => {
  if (mongoose.connection.readyState === 1 && ISOLATED_DB.test(mongoose.connection.db?.databaseName ?? "")) {
    await mongoose.connection.db?.dropDatabase().catch(() => undefined);
  }
  await mongoose.disconnect().catch(() => undefined);
});

function skipUnlessReady(t: { skip: (reason: string) => void }): boolean {
  if (!ready) t.skip("requires the loopback replica and an isolated TEST_MONGO_DATABASE_NAME");
  return ready;
}

const uniqueJob = () => String(5_900_000 + ++seq);
const uniquePhone = () => `21255${String(10_000 + ++seq)}`;

function context(): CanonicalCommandContext {
  const id = new mongoose.Types.ObjectId().toHexString();
  const actor = createVantageApiSecretActor(`auto-${id}`);
  return {
    command_id: id,
    idempotency_key: `auto-${id}`,
    payload_checksum: id.padEnd(64, "0"),
    actor,
    initiator: actor,
    provenance: { origin: "vantage_admin", run_id: null, source_receipt_id: null, source_connection_key: null },
  };
}

const filing = (fields: Record<string, unknown>) => ({
  lead_type: "Auto", book_date: "2026-12-28", customer_name: "Maggie Synthetic", agent: AGENT,
  binder_amount: 1020, deposit_amount: 1020, merchant: MERCHANT, ...fields,
});

async function file(fields: Record<string, unknown>, ctx = context()) {
  const { data } = await runExistingCreateBookedLeadFromSource({ data: filing(fields), context: ctx });
  return data as { booking: { _id: unknown }; warnings: string[]; lead_result: LeadResult; reconciliation_case_id?: string };
}

const callLead = (fields: Record<string, unknown> = {}) => getCallLeadModel().create({
  name: "Caller", phone_number: uniquePhone(), source_company: "tbm_leads", crm_source_label_snapshot: "10best Inbounds", ...fields,
});
const formLead = (fields: Record<string, unknown> = {}) => getFormLeadModel().create({
  name: "Form", phone_number: uniquePhone(), pickup_zip: "10001", destination_zip: "94105", move_size: "Studio",
  local: "long_distance", source_company: "tbm_leads", crm_source_label_snapshot: "TBM Forms", ref_no: `auto-${++seq}`, ...fields,
});
const leadCounts = async () => [await getFormLeadModel().countDocuments(), await getCallLeadModel().countDocuments()];
const saved = (result: { booking: { _id: unknown } }) => BookedLead.findById(result.booking._id).lean();

test("a blank source links the one available Call Lead with the job, past a duplicate, and takes its source", async (t) => {
  if (!skipUnlessReady(t)) return;
  const job = uniqueJob();
  const lead = await callLead({ job_no: job, cpl: 190, local: "local" });
  await callLead({ job_no: job, duplicate: true });
  const before = await leadCounts();
  const result = await file({ job_no: `P${job}`, local: "long_distance" });
  assert.equal(result.lead_result.linked, true);
  assert.equal(result.lead_result.lead?.lead_id, String(lead._id));
  const booking = await saved(result);
  assert.deepEqual([booking?.source, booking?.customer_name, booking?.booking_origin], ["10best Inbounds", "Maggie Synthetic", "owner_booking"]);
  const after = await getCallLeadModel().findById(lead._id).lean();
  assert.deepEqual([String(after?.booked), after?.cpl, after?.local], [String(booking?._id), 190, "local"], "the lead is only marked booked");
  assert.deepEqual(await leadCounts(), before);
});

test("a LID or a Mongo ID links on another job number and source; both differences show and the lead keeps its source", async (t) => {
  if (!skipUnlessReady(t)) return;
  const leadJob = uniqueJob();
  for (const lead of [await formLead({ lid: "auto-lid-1", job_no: leadJob }), await formLead({ job_no: leadJob })]) {
    const job = `P${uniqueJob()}`;
    const result = await file({ job_no: job, lead_id: lead.lid ? " AUTO-lid-1 " : String(lead._id), source_granularity_label: "Top10 Inbounds" });
    assert.equal(result.lead_result.lead?.lead_id, String(lead._id));
    assert.deepEqual(result.lead_result.differences, [
      { field: "job_number", booking: job, lead: leadJob },
      { field: "source", booking: "Top10 Inbounds", lead: "TBM Forms" },
    ]);
    const booking = await saved(result);
    assert.deepEqual([booking?.source, booking?.source_granularity?.label], ["top10_leads", "Top10 Inbounds"]);
    assert.match(booking?.job_no_override_reason ?? "", new RegExp(leadJob));
    const after = await getFormLeadModel().findById(lead._id).lean();
    assert.deepEqual([after?.source_company, after?.crm_source_label_snapshot], ["tbm_leads", "TBM Forms"]);
  }
});

test("a lead problem still saves the booking without a lead, says why, and leaves every lead alone", async (t) => {
  if (!skipUnlessReady(t)) return;
  const otherBooking = new mongoose.Types.ObjectId();
  const phone = uniquePhone();
  const phoneLead = await callLead({ phone_number: phone });
  const bookedLead = await formLead({ booked: otherBooking });
  const before = await leadCounts();
  const cases: Array<[Record<string, unknown>, LeadResult["reason"], string[]]> = [
    [{ customer_phone: phone }, "no_lead_found", [String(phoneLead._id)]],
    [{ lead_id: "NO-SUCH-LID" }, "lead_id_not_found", []],
    [{ lead_id: String(bookedLead._id) }, "lead_already_booked", []],
    [{ source_granularity_label: "Nowhere Leads" }, "no_lead_found", []],
  ];
  for (const [fields, reason, suggestions] of cases) {
    const result = await file({ job_no: `P${uniqueJob()}`, ...fields });
    assert.deepEqual([result.lead_result.linked, result.lead_result.reason], [false, reason]);
    assert.deepEqual(result.lead_result.suggestions.map((entry) => entry.lead_id), suggestions);
    const booking = await saved(result);
    assert.deepEqual([booking?.is_leadless_booking, booking?.source, booking?.customer_name], [true, "not_provided", "Maggie Synthetic"]);
    const pendingCase = await BookingLeadReconciliationCase.findOne({ booking: booking?._id, status: "pending" }).lean();
    // The cron may link by job number later, but not after a typed ID.
    assert.equal(Boolean(pendingCase?.retry?.next_attempt_at), !fields.lead_id, reason ?? "");
    // The same suggestion waits on the booking's own page.
    assert.deepEqual((await suggestLeadsForBooking(booking!)).map((entry) => entry.lead_id), suggestions);
  }
  assert.deepEqual(await leadCounts(), before);
  assert.equal(String((await getFormLeadModel().findById(bookedLead._id).lean())?.booked), String(otherBooking));
  assert.equal((await getCallLeadModel().findById(phoneLead._id).lean())?.booked ?? null, null);
});

test("a failed lead lookup still saves the booking", async (t) => {
  if (!skipUnlessReady(t)) return;
  const input = createBookedLeadFromSourceSchema.parse(filing({ job_no: `P${uniqueJob()}`, binder_amount: 2000 })) as CreateAutoBookingInput;
  const pending = await withTransaction((session) =>
    createAutoBookingInTransaction(input, { session, now: new Date() }, { findLeads: async () => { throw new Error("lookup down"); } }));
  const result = await pending!.finalize() as { lead_result: LeadResult; warnings: string[] };
  assert.equal(result.lead_result.reason, "matching_unavailable");
  assert.ok(result.warnings.includes("The binder is larger than the deposit"));
});

test("the older call route never turns \"not provided\" into Main Site on the lead", async (t) => {
  if (!skipUnlessReady(t)) return;
  const job = uniqueJob();
  const lead = await callLead({ job_no: job });
  await runExistingCreateBookedLeadFromSource({ context: context(), data: {
    lead_type: "CallLead", call_job_no: job, source_company: "not_provided", book_date: "2026-12-28", agent: AGENT,
    binder_amount: 10, deposit_amount: 10, merchant: MERCHANT, require_unbooked_lead: true,
  } });
  const after = await getCallLeadModel().findById(lead._id).lean();
  assert.deepEqual([Boolean(after?.booked), after?.source_company, after?.crm_source_label_snapshot], [true, "tbm_leads", "10best Inbounds"]);
});

test("a job number that already has a booking is refused with that booking, prefix or not; a retry returns the same result", async (t) => {
  if (!skipUnlessReady(t)) return;
  const job = uniqueJob();
  const ctx = context();
  const first = await file({ job_no: `P${job}`, lead_id: "NO-SUCH-LID" }, ctx);
  await assert.rejects(() => file({ job_no: job }), (error: unknown) =>
    error instanceof NewBookingRefusedError && error.reason === "job_number_taken" && error.existingBookingId === String(first.booking._id));
  const retry = await file({ job_no: `P${job}`, lead_id: "NO-SUCH-LID" }, ctx);
  assert.equal(String(retry.booking._id), String(first.booking._id));
  assert.deepEqual([retry.lead_result.linked, retry.lead_result.reason], [false, "lead_id_not_found"]);
});

test("a customer name can be corrected later, on the customer too, and never takes over a stranger's record", async (t) => {
  if (!skipUnlessReady(t)) return;
  const stranger = await Customer.create({ full_name: "Maria Synthetic", normalized_name: "maria synthetic", phone_number: "2125559999" });
  const rename = async (bookingId: unknown, customer_name: string) => {
    await runExistingUpdateBookedLead({ booking_id: String(bookingId), patch: { customer_name }, context: context() });
    return BookedLead.findById(bookingId).populate<{ customer: { _id: unknown; full_name: string; phone_number?: string } }>("customer").lean();
  };
  const phone = uniquePhone();
  const withPhone = await file({ job_no: `P${uniqueJob()}`, customer_phone: phone });
  // As the December 28 bookings were filed: a phone on the case, no name and no customer.
  await BookedLead.updateOne({ _id: String(withPhone.booking._id) }, { $unset: { customer: 1, customer_name: 1 } });
  const renamed = await rename(withPhone.booking._id, "Maria Synthetic");
  assert.deepEqual([renamed?.customer_name, renamed?.customer?.full_name, renamed?.customer?.phone_number], ["Maria Synthetic", "Maria Synthetic", phone]);

  const noPhone = await file({ job_no: `P${uniqueJob()}`, customer_name: "Maria Synthetic" });
  assert.notEqual(String((await saved(noPhone))?.customer), String(stranger._id));

  // The booking's own name is already right, but the shared customer was renamed by a lead.
  await Customer.updateOne({ _id: String(renamed?.customer?._id) }, { $set: { full_name: "WIRELESS CALLER" } });
  assert.equal((await rename(withPhone.booking._id, "Maria Synthetic"))?.customer?.full_name, "Maria Synthetic");
});
