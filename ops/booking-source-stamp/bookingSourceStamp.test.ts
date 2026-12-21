import assert from "node:assert/strict";
import test from "node:test";
import { planBookingSourceStamp, type BookingInput, type Granularity } from "./bookingSourceStamp";

const g = (id: string, label: string): Granularity => ({ id, key: label.toLowerCase().replace(/\W+/g, "_"), label, company_id: "c" });
const GRAN = new Map([["g10best", g("g10best", "10best Inbounds")], ["gtop10", g("gtop10", "Top10 Inbounds")], ["gtbmforms", g("gtbmforms", "TBM Forms")]]);
const base: BookingInput = {
  _id: "b", job_no: "5569167", normalized_job_no: "5569167", source: "tbm_leads", lead_model: null, local: null,
  is_referral_booking: false, domain_revision: 1, has_stamp: false,
  employee_granularity_id: null, employee_label: null, lead_granularity_id: null, granot_granularity_id: null,
};

test("planBookingSourceStamp picks Granot, then entered, then the lead; never a slug", () => {
  const cases: Array<[string, Partial<BookingInput>, { label: string; basis: string; differs?: boolean } | "unresolved" | "skip"]> = [
    ["Granot leadless (tbm_leads)", { granot_granularity_id: "g10best" }, { label: "10best Inbounds", basis: "granot" }],
    ["Granot over the lead (Top10 call, Granot 10best)", { lead_model: "CallLead", lead_granularity_id: "gtop10", granot_granularity_id: "g10best" }, { label: "10best Inbounds", basis: "granot", differs: true }],
    ["referral", { source: "referral", is_referral_booking: true, granot_granularity_id: "g10best" }, { label: "Referral", basis: "referral" }],
    ["employee booking", { employee_granularity_id: "gtbmforms" }, { label: "TBM Forms", basis: "booking_input" }],
    ["lead only", { lead_model: "CallLead", lead_granularity_id: "gtop10" }, { label: "Top10 Inbounds", basis: "lead_origin" }],
    ["nothing to go on", {}, "unresolved"],
    ["already stamped", { has_stamp: true, granot_granularity_id: "g10best" }, "skip"],
  ];
  for (const [name, fields, expected] of cases) {
    const plan = planBookingSourceStamp([{ ...base, ...fields }], GRAN, "test-db");
    if (expected === "skip") { assert.equal(plan.items.length + plan.unresolved.length, 0, name); continue; }
    if (expected === "unresolved") { assert.equal(plan.unresolved.length, 1, name); continue; }
    assert.equal(plan.items[0]?.label, expected.label, name);
    assert.equal(plan.items[0]?.basis, expected.basis, name);
    assert.equal(plan.items[0]?.granot_differs_from_lead, expected.differs ?? false, name);
  }
});
