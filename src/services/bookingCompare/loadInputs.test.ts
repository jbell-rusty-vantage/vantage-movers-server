import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCompareInputs, type CompareRecords } from "./loadInputs";

const records: CompareRecords = {
  bookings: [
    {
      _id: "b1", job_no: "P5000001", job_aliases: ["5000009"], book_date: new Date("2026-09-10T00:00:00Z"), customer_name: null, customer: "c1", lead_ref: "l1",
      deposit_amount: 500, total_binder_amount: 600, source: "company_a", source_granularity: { label: "A Inbounds" },
      agent_allocations: [{ agent: "a1", agent_name_snapshot: "Old Name" }, { agent: "gone", agent_name_snapshot: "Left Rep" }],
    },
    {
      _id: "b2", job_no: "5000002", book_date: new Date("2026-09-11T04:00:00Z"), customer: null, lead_ref: "l2",
      deposit_amount: 100, total_binder_amount: 100, source: "company_a", source_granularity: null, agent_allocations: [{ agent: "a2", agent_name_snapshot: "Rep Two" }],
    },
  ],
  cancellations: [{ booked_lead: "b2", cancel_date: new Date("2026-09-20T00:00:00Z"), refund_amount: 100 }],
  customers: [{ _id: "c1", name: "Pat Doe", phone: null }],
  leads: [{ _id: "l1", name: "Someone Else", phone: "555-010-0001" }, { _id: "l2", name: "Sam Roe", phone: "5550100002" }],
  agents: [
    { _id: "a1", name: "Rep One", normalized_name: "rep one", name_aliases: ["r. one", "shared"] },
    { _id: "a2", name: "Rep Two", normalized_name: "rep two", name_aliases: ["shared", "rep one"] },
  ],
  granularities: [
    { _id: "g1", granularity_key: "a.call", crm_label: "A Inbounds", owner_label: "A calls", aliases: ["both"] },
    { _id: "g2", granularity_key: "a.form", crm_label: "A Forms", owner_label: "A forms page", aliases: ["both", "a inbounds"] },
  ],
  labelMappings: [{ normalized_label: "a legacy", source_granularity: "g2" }],
  links: [
    { normalized_job_no: "P5000001", source_scope: { source_granularity_id: "g1" } }, { normalized_job_no: "5000001", source_scope: { source_granularity_id: "g1" } },
    { normalized_job_no: "P5000002", source_scope: { source_granularity_id: "g1" } }, { normalized_job_no: "5000002", source_scope: { source_granularity_id: "g2" } },
  ],
  bookingCases: [
    { normalized_job_no: "P5000003", state: "open", sequence_number: 2, opened_at: new Date("2026-09-13T02:00:00Z"), evidence: [{ action: "priority_5", captured_at: new Date("2026-09-13T02:00:00Z"), observation_id: "o4" }], source_scope: { source_granularity_id: "g2" }, observed_context: { contact: { name: "Kim Poe", phone_number: "5550100003" }, granot_username: "REP" } },
    { normalized_job_no: "P5000001", state: "resolved", sequence_number: 1, opened_at: new Date("2026-09-10T15:00:00Z"), evidence: [{ action: "booked", captured_at: new Date("2026-09-10T15:00:00Z"), observation_id: "o3" }] },
    {
      normalized_job_no: "P5000004", state: "resolved", sequence_number: 3, opened_at: new Date("2026-09-14T15:00:00Z"),
      evidence: [
        { action: "release", captured_at: new Date("2026-09-15T15:00:00Z"), observation_id: { toString: () => "o2" } },
        { action: "booked", captured_at: new Date("2026-09-14T15:00:00Z"), observation_id: { toString: () => "o1" } },
      ],
    },
  ],
  openReleaseJobs: ["P5000002"],
};

test("records become classifier inputs: names, dates, registry keys and Granot facts", () => {
  const { vantage, granot, sourceKey, agentKey } = buildCompareInputs(records);
  assert.deepEqual(vantage, [
    { id: "b1", job_no: "P5000001", job_aliases: ["5000009"], book_date: "2026-09-10", customer: "Pat Doe", phone: "555-010-0001", deposit: 500, binder: 600, agents: ["Rep One", "Left Rep"], source: "A Inbounds", cancellation: null },
    { id: "b2", job_no: "5000002", book_date: "2026-09-11", customer: "Sam Roe", phone: "5550100002", deposit: 100, binder: 100, agents: ["Rep Two"], source: "company_a", cancellation: { date: "2026-09-20", refund_amount: 100 } },
  ]);
  const jobs = Object.fromEntries(granot.map((g) => [g.job_no.replace("P", ""), g]));
  // Resolved case: no book date, so it can never raise `granot_only`. Open case: the New York day it was raised.
  assert.deepEqual([jobs["5000001"]!.status, jobs["5000001"]!.book_date, jobs["5000001"]!.source], ["booked", undefined, "A Inbounds"]);
  assert.deepEqual([jobs["5000003"]!.book_date, jobs["5000003"]!.source, jobs["5000003"]!.phone], ["2026-09-12", "A Forms", "5550100003"]);
  assert.equal(jobs["5000003"]!.status, undefined, "Priority 5 alone is not a booking");
  assert.equal(jobs["5000004"]!.status, "released", "the case's latest evidence decides, whatever its order");
  // Two links that disagree on the source leave it unknown; an open release case marks the job released.
  assert.deepEqual([jobs["5000002"]!.status, jobs["5000002"]!.source], ["released", undefined]);
  // Our own label beats an alias; an alias two entries share resolves to neither.
  assert.deepEqual(["A  inbounds", "a legacy", "A forms page", "both", "Referral"].map(sourceKey), ["a.call", "a.form", "a.form", "both", "referral"]);
  assert.deepEqual(["Rep  One", "R. One", "shared", "Nobody"].map(agentKey), ["a1", "a1", "shared", "nobody"]);
});
