import assert from "node:assert/strict";
import test from "node:test";
import {
  bookingSourceAssignment,
  evaluateConnectPreconditions,
  isConnectableLeadlessBooking,
  isEligibleConnectLead,
  leadMatchesBookingSource,
} from "./connectLead";

const leadId = "a".repeat(24);
const selected = { lead_model: "FormLead" as const, lead_id: leadId };
const companyId = "c".repeat(24);
const granularityId = "d".repeat(24);

const leadlessBooking = {
  is_leadless_booking: true,
  is_referral_booking: false,
  domain_revision: 2,
  source: "best-relocation",
};

const eligibleLead = {
  duplicate: false,
  bad_lead: null,
  source_company: "best-relocation",
  lead_source_company: companyId,
  source_granularity_id: granularityId,
};

test("Eligible Connect Leads exclude Duplicate, Bad, cancelled, booked, and unmatched Call Leads", () => {
  assert.equal(isEligibleConnectLead(eligibleLead, "FormLead"), true);
  assert.equal(isEligibleConnectLead({ ...eligibleLead, duplicate: true }, "FormLead"), false);
  assert.equal(isEligibleConnectLead({ ...eligibleLead, bad_lead: "spam" }, "FormLead"), false);
  assert.equal(isEligibleConnectLead({ ...eligibleLead, cancelled: new Date() }, "FormLead"), false);
  assert.equal(isEligibleConnectLead({ ...eligibleLead, booked: leadId }, "FormLead"), false);
  assert.equal(isEligibleConnectLead({ created_on_unmatched: true }, "CallLead"), false);
  assert.equal(isEligibleConnectLead({ created_on_unmatched: false }, "CallLead"), true);
  assert.equal(isEligibleConnectLead(null, "FormLead"), false);
});

test("any active, non-referral Booking without a Lead can be connected, whichever form filed it", () => {
  const cases: Array<[string, Record<string, unknown>, boolean]> = [
    ["Granot, no origin", {}, true],
    ["Owner form", { booking_origin: "owner_booking" }, true],
    ["employee form", { booking_origin: "employee_booking" }, true],
    ["Owner backfill", { booking_origin: "owner_backfill" }, true],
    ["referral", { is_referral_booking: true }, false],
    ["cancelled", { booking_origin: "owner_booking", cancelled: leadId }, false],
    ["already has a Lead", { lead_ref: leadId, lead_model: "FormLead" }, false],
  ];
  for (const [name, change, expected] of cases) {
    assert.equal(isConnectableLeadlessBooking({ ...leadlessBooking, ...change }), expected, name);
  }
});

test("a form Booking's stored source label is in scope for a Lead of that source", () => {
  const lead = { source_company: "10best_leads", crm_source_label_snapshot: "10best Inbounds" };
  const inScope = (source: string) =>
    leadMatchesBookingSource(lead, bookingSourceAssignment({ ...leadlessBooking, source }));
  assert.equal(inScope("10best_leads"), true);
  assert.equal(inScope("10best Inbounds"), true);
  assert.equal(inScope("Main Site"), false);
  assert.equal(inScope("not_provided"), true);
});

test("IDENTITY_CONFLICT when another Booking already owns the Lead", () => {
  const result = evaluateConnectPreconditions({
    booking: leadlessBooking,
    expected_booking_revision: 2,
    selected_lead: selected,
    lead: eligibleLead,
    lead_owned_by_other_booking: true,
  });
  assert.equal(result.kind, "reject");
  if (result.kind === "reject") {
    assert.equal(result.code, "IDENTITY_CONFLICT");
    assert.match(result.message, /another Booking/);
  }
});

test("out-of-scope without override is rejected; with reason it connects", () => {
  const assignment = { lead_source_company: "f".repeat(24), source_granularity_id: granularityId };
  const missing = evaluateConnectPreconditions({
    booking: leadlessBooking,
    expected_booking_revision: 2,
    selected_lead: selected,
    lead: eligibleLead,
    lead_owned_by_other_booking: false,
    source_assignment: assignment,
  });
  assert.equal(missing.kind, "reject");
  if (missing.kind === "reject") assert.equal(missing.code, "VALIDATION_FAILED");

  const withReason = evaluateConnectPreconditions({
    booking: leadlessBooking,
    expected_booking_revision: 2,
    selected_lead: selected,
    lead: eligibleLead,
    lead_owned_by_other_booking: false,
    source_assignment: assignment,
    out_of_scope_override_reason: "Owner confirmed this is the same household.",
  });
  assert.deepEqual(withReason, { kind: "connect", in_scope: false });

  // The Owner filed it himself: the difference is recorded, not questioned (2026-12-29).
  const ownerForm = evaluateConnectPreconditions({
    booking: { ...leadlessBooking, booking_origin: "owner_booking" },
    expected_booking_revision: 2,
    selected_lead: selected,
    lead: eligibleLead,
    lead_owned_by_other_booking: false,
    source_assignment: assignment,
  });
  assert.deepEqual(ownerForm, { kind: "connect", in_scope: false });
});
