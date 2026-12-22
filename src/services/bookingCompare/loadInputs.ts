/**
 * Vantage's and Granot's side of a Compare run (B7b). `loadCompareRecords` only reads; the pure
 * `buildCompareInputs` turns the records into classifier inputs and the two registry resolvers.
 *
 * Granot facts come from what Vantage already stores: active record links (the source Granot filed the
 * job under), booking cases (their latest evidence says Booked or Release) and open release cases. A
 * resolved case was decided by staff, so only an open one can raise `granot_only`.
 */
import { Agent } from "../../models/Agent";
import { BookedLead } from "../../models/BookedLead";
import { getCallLeadModel } from "../../models/CallLead";
import { CancelledLead } from "../../models/CancelledLead";
import { Customer } from "../../models/Customer";
import { getFormLeadModel } from "../../models/FormLead";
import { getGranotBookingReconciliationCaseModel } from "../../models/GranotBookingReconciliationCase";
import { getGranotRecordLinkModel } from "../../models/GranotRecordLink";
import { getGranotReleaseReconciliationCaseModel } from "../../models/GranotReleaseReconciliationCase";
import { getLeadSourceGranularityModel } from "../../models/LeadSourceGranularity";
import { getLeadSourceLabelMappingModel } from "../../models/LeadSourceLabelMapping";
import { floridaCalendarDateInputValue } from "../../utils/easternTime";
import { bookingJobDigits } from "../bookings/bookingIdentity";
import { selectBookingIntakeLatestAction, type BookingIntakeLatestActionEvidence } from "../granotLifecycle/bookingIntakeLatestAction";
import { normalizeSourceLabel } from "../operationsRegistry/sourceLabelNormalize";
import type { GranotJob, VantageBooking } from "./classify";

type Id = { toString(): string };
type Contact = { _id: Id; name?: string | null; phone?: string | null };
type SourceScope = { source_granularity_id?: Id | null } | null;

export type CompareRecords = {
  bookings: Array<{
    _id: Id; job_no?: string | null; job_aliases?: string[] | null; book_date: Date; customer_name?: string | null;
    customer?: Id | null; lead_ref?: Id | null; deposit_amount: number; total_binder_amount: number; source: string;
    source_granularity?: { label?: string | null } | null;
    agent_allocations: Array<{ agent: Id; agent_name_snapshot: string }>;
  }>;
  cancellations: Array<{ booked_lead: Id; cancel_date: Date; refund_amount: number }>;
  customers: Contact[];
  leads: Contact[];
  agents: Array<{ _id: Id; name: string; normalized_name: string; name_aliases?: string[] | null }>;
  granularities: Array<{ _id: Id; granularity_key: string; crm_label: string; owner_label: string; aliases?: string[] | null }>;
  labelMappings: Array<{ normalized_label: string; source_granularity: Id }>;
  links: Array<{ normalized_job_no: string; source_scope?: SourceScope }>;
  bookingCases: Array<{
    normalized_job_no: string; state: string; sequence_number: number; opened_at: Date; source_scope?: SourceScope;
    evidence?: Array<Omit<BookingIntakeLatestActionEvidence, "observation_id"> & { observation_id: Id }> | null;
    observed_context?: { contact?: { name?: string | null; phone_number?: string | null } | null; granot_username?: string | null } | null;
  }>;
  openReleaseJobs: string[];
};

export type CompareInputs = {
  vantage: VantageBooking[];
  granot: GranotJob[];
  sourceKey: (label: string) => string;
  agentKey: (name: string) => string;
};

/** Book and cancel dates are stored at midnight UTC or midnight New York: the UTC day is right for both. */
const isoDay = (d: Date) => new Date(d).toISOString().slice(0, 10);
const words = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");

/** Priority 5 on its own is not a booking, so a case holding nothing else has no status. */
function caseStatus(evidence: CompareRecords["bookingCases"][number]["evidence"]) {
  const latest = selectBookingIntakeLatestAction((evidence ?? []).map((e) => ({ ...e, observation_id: String(e.observation_id) })));
  return latest === "release" ? "released" : latest === "booked" ? "booked" : undefined;
}

/** First entry wins; a key that later points somewhere else is ambiguous only among equals, so callers add the strongest first. */
function addAll(map: Map<string, string>, entries: Array<[string, string]>) {
  const fresh = new Map<string, Set<string>>();
  for (const [key, value] of entries) {
    if (key && !map.has(key)) (fresh.get(key) ?? fresh.set(key, new Set()).get(key)!).add(value);
  }
  for (const [key, values] of fresh) if (values.size === 1) map.set(key, [...values][0]!);
}

export function buildCompareInputs(records: CompareRecords): CompareInputs {
  const granularity = new Map(records.granularities.map((g) => [String(g._id), g]));
  const sources = new Map<string, string>();
  addAll(sources, records.granularities.map((g) => [normalizeSourceLabel(g.crm_label), g.granularity_key]));
  addAll(sources, records.labelMappings.flatMap((m) => {
    const g = granularity.get(String(m.source_granularity));
    return g ? [[m.normalized_label, g.granularity_key] as [string, string]] : [];
  }));
  addAll(sources, records.granularities.flatMap((g) =>
    [g.owner_label, ...(g.aliases ?? [])].map((l) => [normalizeSourceLabel(l), g.granularity_key] as [string, string])));

  const agents = new Map<string, string>();
  addAll(agents, records.agents.map((a) => [words(a.normalized_name), String(a._id)]));
  addAll(agents, records.agents.flatMap((a) => (a.name_aliases ?? []).map((n) => [words(n), String(a._id)] as [string, string])));
  const agentName = new Map(records.agents.map((a) => [String(a._id), a.name]));

  const contact = new Map([...records.leads, ...records.customers].map((c) => [String(c._id), c]));
  const cancellation = new Map(records.cancellations.map((c) => [String(c.booked_lead), c]));
  const vantage = records.bookings.map((b): VantageBooking => {
    const people = [b.customer, b.lead_ref].flatMap((id) => contact.get(String(id)) ?? []);
    const cancelled = cancellation.get(String(b._id));
    return {
      id: String(b._id),
      job_no: b.job_no ?? null,
      ...(b.job_aliases?.length ? { job_aliases: b.job_aliases } : {}),
      book_date: isoDay(b.book_date),
      customer: b.customer_name?.trim() || people.find((p) => p.name?.trim())?.name?.trim() || "",
      phone: people.find((p) => p.phone?.trim())?.phone?.trim() || undefined,
      deposit: b.deposit_amount,
      binder: b.total_binder_amount,
      agents: b.agent_allocations.map((a) => agentName.get(String(a.agent)) ?? a.agent_name_snapshot),
      source: b.source_granularity?.label?.trim() || b.source,
      cancellation: cancelled ? { date: isoDay(cancelled.cancel_date), refund_amount: cancelled.refund_amount } : null,
    };
  });

  const granot = new Map<string, GranotJob>();
  const labelOf = (scope?: SourceScope) => granularity.get(String(scope?.source_granularity_id))?.crm_label;
  // One job often has two links ("P5561881" and "5561881"). They agree on the source; if they ever do not, it is unknown.
  for (const link of records.links) {
    const digits = bookingJobDigits(link.normalized_job_no);
    if (!digits) continue;
    const [source, twin] = [labelOf(link.source_scope), granot.get(digits)];
    if (!twin) granot.set(digits, { job_no: link.normalized_job_no, source });
    else if (twin.source !== source) twin.source = undefined;
  }
  for (const c of [...records.bookingCases].sort((a, b) => a.sequence_number - b.sequence_number)) {
    const digits = bookingJobDigits(c.normalized_job_no);
    if (!digits) continue;
    const link = granot.get(digits);
    granot.set(digits, {
      job_no: c.normalized_job_no,
      status: caseStatus(c.evidence),
      // Granot's own book date is not stored: the day the open case was raised stands in for it.
      ...(c.state === "open" ? { book_date: floridaCalendarDateInputValue(new Date(c.opened_at)) } : {}),
      source: link?.source ?? labelOf(c.source_scope),
      rep: c.observed_context?.granot_username?.trim() || undefined,
      customer: c.observed_context?.contact?.name?.trim() || undefined,
      phone: c.observed_context?.contact?.phone_number?.trim() || undefined,
    });
  }
  for (const job of records.openReleaseJobs) {
    const digits = bookingJobDigits(job);
    if (digits) granot.set(digits, { ...(granot.get(digits) ?? { job_no: job }), status: "released" });
  }

  return {
    vantage,
    granot: [...granot.values()],
    sourceKey: (label) => sources.get(normalizeSourceLabel(label)) ?? normalizeSourceLabel(label),
    agentKey: (name) => agents.get(words(name)) ?? words(name),
  };
}

export async function loadCompareRecords(): Promise<CompareRecords> {
  const [bookings, cancellations, agents, granularities, labelMappings, links, bookingCases, releases] = await Promise.all([
    BookedLead.find({}).select({
      job_no: 1, job_aliases: 1, book_date: 1, customer_name: 1, customer: 1, lead_ref: 1, lead_model: 1, deposit_amount: 1,
      total_binder_amount: 1, source: 1, "source_granularity.label": 1, "agent_allocations.agent": 1, "agent_allocations.agent_name_snapshot": 1,
    }).lean().exec(),
    CancelledLead.find({}).select({ booked_lead: 1, cancel_date: 1, refund_amount: 1 }).lean().exec(),
    Agent.find({}).select({ name: 1, normalized_name: 1, name_aliases: 1 }).lean().exec(),
    getLeadSourceGranularityModel().find({}).select({ granularity_key: 1, crm_label: 1, owner_label: 1, aliases: 1 }).lean().exec(),
    getLeadSourceLabelMappingModel().find({ namespace: "sheet_lead_source", active: true }).select({ normalized_label: 1, source_granularity: 1 }).lean().exec(),
    getGranotRecordLinkModel().find({ state: "active" }).select({ normalized_job_no: 1, source_scope: 1 }).lean().exec(),
    getGranotBookingReconciliationCaseModel().find({}).select({
      normalized_job_no: 1, state: 1, sequence_number: 1, opened_at: 1, source_scope: 1,
      "evidence.action": 1, "evidence.captured_at": 1, "evidence.observation_id": 1,
      "observed_context.contact.name": 1, "observed_context.contact.phone_number": 1, "observed_context.granot_username": 1,
    }).lean().exec(),
    getGranotReleaseReconciliationCaseModel().find({ state: "open" }).select({ normalized_job_no: 1 }).lean().exec(),
  ]);
  const ids = (pick: (b: (typeof bookings)[number]) => unknown) =>
    [...new Set(bookings.map(pick).filter(Boolean).map(String))];
  const [customers, forms, calls] = await Promise.all([
    Customer.find({ _id: { $in: ids((b) => b.customer) } }).select({ full_name: 1, phone_number: 1 }).lean().exec(),
    getFormLeadModel().find({ _id: { $in: ids((b) => b.lead_model === "FormLead" && b.lead_ref) } }).select({ name: 1, phone_number: 1, "granot_contact_snapshot.name": 1 }).lean().exec(),
    getCallLeadModel().find({ _id: { $in: ids((b) => b.lead_model === "CallLead" && b.lead_ref) } }).select({ name: 1, phone_number: 1, "granot_contact_snapshot.name": 1 }).lean().exec(),
  ]);
  return {
    bookings: bookings as unknown as CompareRecords["bookings"],
    cancellations: cancellations as unknown as CompareRecords["cancellations"],
    customers: customers.map((c) => ({ _id: c._id, name: c.full_name, phone: c.phone_number })),
    // A Call Lead often has no name of its own, only the one Granot reported.
    leads: ([...forms, ...calls] as Array<{ _id: Id; name?: string | null; phone_number?: string | null; granot_contact_snapshot?: { name?: string | null } | null }>)
      .map((l) => ({ _id: l._id, name: l.name?.trim() || l.granot_contact_snapshot?.name, phone: l.phone_number })),
    agents, granularities,
    labelMappings: labelMappings as unknown as CompareRecords["labelMappings"],
    links: links as unknown as CompareRecords["links"],
    bookingCases: bookingCases as unknown as CompareRecords["bookingCases"],
    openReleaseJobs: releases.map((r) => r.normalized_job_no),
  };
}
