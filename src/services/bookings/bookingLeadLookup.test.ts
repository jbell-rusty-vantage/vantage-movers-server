import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseBookingLead, type FoundLead, type LeadMatch, type LeadModelName } from "./bookingLeadLookup";

const lead = (id: string, model: LeadModelName, matched_by: LeadMatch[], state: Record<string, unknown> = {}): FoundLead =>
  ({ model, matched_by, lead: { _id: id, ...state } });

test("which lead a booking links, and what it says when it links none", () => {
  const job: LeadMatch[] = ["job_number"];
  const cases: Array<[string, FoundLead[], boolean, { lead: string | null; reason: string | null; suggestions: string[] }]> = [
    ["the only lead with this job", [lead("a", "CallLead", job)], false, { lead: "a", reason: null, suggestions: [] }],
    ["a duplicate beside it doesn't block it", [lead("dup", "CallLead", job, { duplicate: true }), lead("a", "CallLead", job)], false,
      { lead: "a", reason: null, suggestions: [] }],
    ["the form wins over a call on the same job", [lead("call", "CallLead", job), lead("form", "FormLead", job)], false,
      { lead: "form", reason: null, suggestions: [] }],
    ["two calls on one job", [lead("a", "CallLead", job, { createdAt: "2026-12-01" }), lead("b", "CallLead", job, { createdAt: "2026-12-02" })], false,
      { lead: null, reason: "several_leads", suggestions: ["b", "a"] }],
    ["a phone match is only suggested", [lead("a", "CallLead", ["phone"])], false, { lead: null, reason: "no_lead_found", suggestions: ["a"] }],
    ["unusable leads are never suggested", [lead("a", "FormLead", ["phone"], { booked: "x" })], false, { lead: null, reason: "no_lead_found", suggestions: [] }],
    ["a typed ID decides over the job number", [lead("typed", "CallLead", ["lead_id"]), lead("form", "FormLead", job)], true,
      { lead: "typed", reason: null, suggestions: [] }],
    ["a typed ID that finds nothing still offers the job's lead", [lead("a", "FormLead", job)], true,
      { lead: null, reason: "lead_id_not_found", suggestions: ["a"] }],
    ["booked", [lead("a", "FormLead", ["lead_id"], { booked: "x" })], true, { lead: null, reason: "lead_already_booked", suggestions: [] }],
    ["cancelled keeps booked", [lead("a", "FormLead", ["lead_id"], { booked: "x", cancelled: "y" })], true, { lead: null, reason: "lead_cancelled", suggestions: [] }],
    ["duplicate", [lead("a", "CallLead", ["lead_id"], { duplicate: true })], true, { lead: null, reason: "duplicate_lead", suggestions: [] }],
    ["bad form", [lead("a", "FormLead", ["lead_id"], { bad_lead: "spam" })], true, { lead: null, reason: "bad_lead", suggestions: [] }],
    ["a call RingCentral never qualified", [lead("a", "CallLead", ["lead_id"], { created_on_unmatched: true })], true,
      { lead: null, reason: "lead_not_qualified", suggestions: [] }],
  ];
  for (const [name, found, leadIdGiven, expected] of cases) {
    const choice = chooseBookingLead(found, leadIdGiven);
    assert.deepEqual({
      lead: choice.lead ? String(choice.lead.lead._id) : null,
      reason: choice.reason,
      suggestions: choice.suggestions.map((entry) => String(entry.lead._id)),
    }, expected, name);
  }
});
