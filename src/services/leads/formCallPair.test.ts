import assert from "node:assert/strict";
import { test } from "node:test";
import { formCallPairBlocker, pairJobsDiffer, type PairCallFacts, type PairFormFacts } from "./formCallPair";

// One shared rule for "same customer" (Owner 2026-12-19, docs/knowledge/lead-lifecycle/form-call-siblings.md).
const COMPANY = "650000000000000000000001";
const form = (over: Partial<PairFormFacts> = {}): PairFormFacts => ({
  _id: "650000000000000000000010", lead_source_company: COMPANY, normalized_phone_number: "5550100000",
  normalized_job_no: "5568792", createdAt: new Date("2026-12-01T15:00:00.000Z"), ...over,
});
const call = (over: Partial<PairCallFacts> = {}): PairCallFacts => ({
  _id: "650000000000000000000020", lead_source_company: COMPANY, normalized_phone_number: "5550100000",
  normalized_job_no: "5568793", createdAt: new Date("2026-12-01T15:20:00.000Z"),
  ringcentral: { call_log_id: "c1", duration_seconds: 130, ingestion_source: "call_log_sync", qualification_reason: "call_log_inbound_target_answered_over_120s" },
  ...over,
});

test("formCallPairBlocker: phone plus Lead Source Company within 45 days, any job numbers", () => {
  const cases: Array<[string, PairFormFacts, PairCallFacts, string | null]> = [
    ["pair with a second Granot job", form(), call(), null],
    ["pair through the Granot contact phone", form({ normalized_phone_number: "5550999999", granot_contact_snapshot: { normalized_phone_number: "5550100000" } }), call(), null],
    ["duplicate Form", form({ duplicate: true }), call(), "form_duplicate"],
    ["bad Form", form({ bad_lead: "wrong_number" }), call(), "form_bad"],
    ["unqualified Call", form(), call({ ringcentral: null }), "call_ineligible"],
    ["another company", form(), call({ lead_source_company: "650000000000000000000002" }), "different_company"],
    ["another phone", form(), call({ normalized_phone_number: "5550200000" }), "different_phone"],
    ["46 days apart", form(), call({ createdAt: new Date("2027-01-16T15:20:00.000Z") }), "outside_window"],
  ];
  for (const [name, f, c, expected] of cases) assert.equal(formCallPairBlocker(f, c), expected, name);
  assert.equal(pairJobsDiffer(form(), call()), true);
  assert.equal(pairJobsDiffer(form({ normalized_job_no: "P5568793" }), call()), false);
  assert.equal(pairJobsDiffer(form(), call({ normalized_job_no: null })), false);
});
