import assert from "node:assert/strict";
import { test } from "node:test";
import { notProvidedSourceAssignment } from "../bookings/bookingSource";
import { classifyLeadSourceCompatibility } from "../leads/leadSourceCompatibility";
import { evaluateEmployeeBookingMatch } from "./leadMatchEvaluator";
import type { EvaluatedLeadCandidate, PreparedEmployeeBookingSubmission } from "./types";

const formSubmission: PreparedEmployeeBookingSubmission = {
  submissionId: "550e8400-e29b-41d4-a716-446655440000",
  leadName: "Jane Customer",
  normalizedLeadName: "jane customer",
  phoneNumber: "2125550101",
  normalizedPhoneNumber: "2125550101",
  email: "jane@example.test",
  normalizedEmail: "jane@example.test",
  lid: "EBR-LID-001",
  normalizedLid: "EBR-LID-001",
  jobNo: "EBR-JOB-001",
  normalizedJobNo: "EBR JOB 001",
  binderAmount: 1200,
  depositAmount: 500,
  merchant: "Card",
  agent: "Agent One",
  splitAgent: "Agent Two",
  bookDate: new Date("2026-07-23T00:00:00.000Z"),
  sourceDisplayLabel: "Top10 Forms",
  sourceAssignment: {
    lead_source_company: {} as any,
    source_granularity_id: {} as any,
    source_granularity_key: "top10_form",
    source_company: "top10_leads",
    source_company_label_snapshot: "Top10",
    source_granularity_label_snapshot: "Top10 Forms",
    crm_source_label_snapshot: "Top10 Forms",
    channel: "form",
  },
  local: "long_distance",
  agentAllocations: [],
};

const callSubmission: PreparedEmployeeBookingSubmission = {
  ...formSubmission,
  sourceAssignment: {
    ...formSubmission.sourceAssignment,
    channel: "call",
  },
};

function candidate(
  overrides: Partial<EvaluatedLeadCandidate> &
    Pick<EvaluatedLeadCandidate, "leadId" | "leadModel" | "matchMethods">,
): EvaluatedLeadCandidate {
  return {
    confidence: overrides.matchMethods.includes("job_no") ? "high" : "medium",
    eligibility: "eligible",
    sourceCompatibility: "exact_granularity",
    warnings: [],
    snapshot: {},
    ...overrides,
  };
}

test("evaluateEmployeeBookingMatch prefers the Form Lead when a Form Lead and a Call Lead share the Job Number (either channel)", async () => {
  const form = candidate({ leadId: "64c0f47e4d8b0e5555555555", leadModel: "FormLead", confidence: "high", matchMethods: ["job_no"] });
  const call = candidate({ leadId: "64c0f47e4d8b0e6666666666", leadModel: "CallLead", confidence: "high", matchMethods: ["job_no", "phone"] });
  for (const submission of [formSubmission, callSubmission]) {
    const result = await evaluateEmployeeBookingMatch(submission, [form, call]);
    assert.equal(result.kind, "linked");
    if (result.kind === "linked") {
      assert.equal(result.leadModel, "FormLead");
      assert.equal(result.leadId, "64c0f47e4d8b0e5555555555");
      assert.equal(result.rule, "form_job_no_exact");
      assert.deepEqual(result.candidates.map((c) => c.leadModel), ["FormLead"]);
      assert.ok(result.candidates[0]!.warnings.includes("call_lead_shares_job"));
    }
  }
});

test("evaluateEmployeeBookingMatch keeps two Form Leads plus a Call Lead on one Job Number as multiple_matches", async () => {
  const candidates: EvaluatedLeadCandidate[] = [
    candidate({ leadId: "64c0f47e4d8b0e7777777777", leadModel: "FormLead", matchMethods: ["job_no"] }),
    candidate({ leadId: "64c0f47e4d8b0e8888888888", leadModel: "FormLead", matchMethods: ["job_no"] }),
    candidate({ leadId: "64c0f47e4d8b0e9999999999", leadModel: "CallLead", matchMethods: ["job_no"] }),
  ];
  const result = await evaluateEmployeeBookingMatch(formSubmission, candidates);
  assert.equal(result.kind, "pending");
  if (result.kind === "pending") assert.equal(result.reason, "multiple_matches");
});

test("evaluateEmployeeBookingMatch never auto-links LID, email, or phone under Exact Job Booking Attach", async () => {
  const candidates: EvaluatedLeadCandidate[] = [
    candidate({
      leadId: "64c0f47e4d8b0e1414141414",
      leadModel: "FormLead",
      confidence: "high",
      matchMethods: ["lid", "phone", "email", "normalized_name"],
    }),
  ];

  const result = await evaluateEmployeeBookingMatch(formSubmission, candidates);
  assert.deepEqual(result, {
    kind: "pending",
    reason: "no_match",
    candidates,
  });
});

test("evaluateEmployeeBookingMatch returns channel_conflict for opposite-channel-only Job Number", async () => {
  const candidates: EvaluatedLeadCandidate[] = [
    candidate({
      leadId: "64c0f47e4d8b0e2222222222",
      leadModel: "CallLead",
      confidence: "high",
      matchMethods: ["job_no"],
    }),
  ];

  const result = await evaluateEmployeeBookingMatch(formSubmission, candidates);
  assert.deepEqual(result, {
    kind: "pending",
    reason: "channel_conflict",
    candidates,
  });
});

test("evaluateEmployeeBookingMatch blocks Job Number and Phone pointing to different Leads", async () => {
  const candidates: EvaluatedLeadCandidate[] = [
    candidate({
      leadId: "64c0f47e4d8b0e5555555555",
      leadModel: "CallLead",
      confidence: "high",
      matchMethods: ["job_no"],
    }),
    candidate({
      leadId: "64c0f47e4d8b0e6666666666",
      leadModel: "CallLead",
      matchMethods: ["phone"],
    }),
  ];

  const result = await evaluateEmployeeBookingMatch(callSubmission, candidates);
  assert.equal(result.kind, "pending");
  if (result.kind === "pending") {
    assert.equal(result.reason, "identity_conflict");
  }
});

test("evaluateEmployeeBookingMatch does not auto-link a different same-company granularity", async () => {
  const candidates: EvaluatedLeadCandidate[] = [
    candidate({
      leadId: "64c0f47e4d8b0e7777777777",
      leadModel: "CallLead",
      confidence: "high",
      matchMethods: ["job_no"],
      sourceCompatibility: "same_company",
      snapshot: { source_granularity_key: "another-call-source" },
    }),
  ];

  const result = await evaluateEmployeeBookingMatch(callSubmission, candidates);
  assert.equal(result.kind, "pending");
  if (result.kind === "pending") {
    assert.equal(result.reason, "source_conflict");
  }
});

test("evaluateEmployeeBookingMatch rematch attaches only after a unique job appears", async () => {
  const phoneOnly: EvaluatedLeadCandidate[] = [
    candidate({
      leadId: "64c0f47e4d8b0e8888888888",
      leadModel: "CallLead",
      matchMethods: ["phone"],
    }),
  ];
  const phoneThenJob: EvaluatedLeadCandidate[] = [
    candidate({
      leadId: "64c0f47e4d8b0e8888888888",
      leadModel: "CallLead",
      confidence: "high",
      matchMethods: ["phone", "job_no"],
    }),
  ];

  const before = await evaluateEmployeeBookingMatch(callSubmission, phoneOnly);
  assert.deepEqual(before, {
    kind: "pending",
    reason: "no_match",
    candidates: phoneOnly,
  });

  const after = await evaluateEmployeeBookingMatch(callSubmission, phoneThenJob);
  assert.equal(after.kind, "linked");
  if (after.kind === "linked") {
    assert.equal(after.rule, "call_job_no_exact");
    assert.equal(after.leadId, "64c0f47e4d8b0e8888888888");
  }
});

test("a booking with no stated source links the one lead holding its Job Number, whatever that lead's source or channel", async () => {
  const lead = { source_company: "tbm_leads", source_granularity_key: "10best_inbounds" };
  const sourceAssignment = notProvidedSourceAssignment("form");
  const call = candidate({
    leadId: "64c0f47e4d8b0e7777777777",
    leadModel: "CallLead",
    matchMethods: ["job_no"],
    sourceCompatibility: classifyLeadSourceCompatibility(lead, { source_company: sourceAssignment.source_company }),
  });
  const result = await evaluateEmployeeBookingMatch({ ...formSubmission, sourceAssignment }, [call]);
  assert.equal(result.kind, "linked");
  if (result.kind === "linked") assert.equal(result.leadId, call.leadId);
});
