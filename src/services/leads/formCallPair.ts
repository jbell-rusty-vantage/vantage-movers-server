/**
 * Form–Call sibling pair (Owner 2026-12-19). Rules: `docs/knowledge/lead-lifecycle/form-call-siblings.md`.
 *
 * One customer can reach Vantage twice: a website Form (Granot job A) and a qualified RingCentral Call from
 * the same phone under the same overarching Lead Source Company (the Call is then a Form Fill on Duplicate
 * Calls). When the rep books the Call under a second Granot job B, the Owner credits the original Form.
 *
 * This module is the one shared rule for "is this Form and this Call the same customer?". It is heuristic by
 * design: phone plus Lead Source Company (not channel granularity), within `FORM_CALL_PAIR_WINDOW_DAYS`.
 * Different job numbers are allowed; they are reported, never auto-merged.
 */
import type { ClientSession } from "mongoose";
import { BookedLead } from "../../models/BookedLead";
import { getCallLeadModel } from "../../models/CallLead";
import { getFormLeadModel } from "../../models/FormLead";
import { jobNumbersEquivalent } from "../bookings/bookingIdentity";
import { hasReportingEligibleCall, reportingEligibleCallLeadFilter } from "./callLeadAdmission";

export const FORM_CALL_PAIR_WINDOW_DAYS = 45;
const DAY_MS = 86_400_000;

type Id = { toString(): string } | string;
type PhoneSnapshot = { normalized_phone_number?: string | null } | null | undefined;

export type PairFormFacts = {
  _id: Id;
  duplicate?: boolean | null;
  bad_lead?: string | null;
  booked?: Id | null;
  cancelled?: Id | null;
  normalized_job_no?: string | null;
  lead_source_company?: Id | null;
  normalized_phone_number?: string | null;
  ingested_contact_snapshot?: PhoneSnapshot;
  granot_contact_snapshot?: PhoneSnapshot;
  createdAt?: Date | null;
};

export type PairCallFacts = {
  _id: Id;
  duplicate?: boolean | null;
  created_on_unmatched?: boolean | null;
  booked?: Id | null;
  booked_via?: Id | null;
  normalized_job_no?: string | null;
  lead_source_company?: Id | null;
  normalized_phone_number?: string | null;
  ingested_contact_snapshot?: PhoneSnapshot;
  createdAt?: Date | null;
  form_fill?: boolean | null;
  ringcentral?: unknown;
  external_call_admission?: unknown;
  external_sheet_review?: unknown;
  source_company?: string | null;
  source_granularity_id?: Id | null;
};

export type PairBlocker =
  | "form_duplicate"
  | "form_bad"
  | "call_ineligible"
  | "different_company"
  | "different_phone"
  | "outside_window";

export const PAIR_FORM_PROJECTION = {
  duplicate: 1, bad_lead: 1, booked: 1, cancelled: 1, normalized_job_no: 1, job_no: 1, lead_source_company: 1,
  normalized_phone_number: 1, "ingested_contact_snapshot.normalized_phone_number": 1,
  "granot_contact_snapshot.normalized_phone_number": 1, createdAt: 1, name: 1, domain_revision: 1,
} as const;

export const PAIR_CALL_PROJECTION = {
  duplicate: 1, created_on_unmatched: 1, booked: 1, booked_via: 1, normalized_job_no: 1, job_no: 1,
  lead_source_company: 1, normalized_phone_number: 1, "ingested_contact_snapshot.normalized_phone_number": 1,
  createdAt: 1, form_fill: 1, ringcentral: 1, source_granularity_id: 1, external_call_admission: 1, external_sheet_review: 1,
  source_company: 1, granot_form_sibling: 1, domain_revision: 1,
} as const;

export function formPairPhones(form: PairFormFacts): string[] {
  return unique([form.normalized_phone_number, form.ingested_contact_snapshot?.normalized_phone_number,
    form.granot_contact_snapshot?.normalized_phone_number]);
}

export function callPairPhones(call: PairCallFacts): string[] {
  return unique([call.normalized_phone_number, call.ingested_contact_snapshot?.normalized_phone_number]);
}

/** Why this Form and Call are not one customer, or `null` when they are a pair (pure). Booked state is not checked here. */
export function formCallPairBlocker(form: PairFormFacts, call: PairCallFacts): PairBlocker | null {
  if (form.duplicate === true) return "form_duplicate";
  if (form.bad_lead) return "form_bad";
  if (!hasReportingEligibleCall(call) || call.duplicate === true || call.created_on_unmatched === true) return "call_ineligible";
  if (!form.lead_source_company || String(form.lead_source_company) !== String(call.lead_source_company ?? "")) return "different_company";
  const phones = new Set(formPairPhones(form));
  if (!callPairPhones(call).some((phone) => phones.has(phone))) return "different_phone";
  if (!(form.createdAt instanceof Date) || !(call.createdAt instanceof Date)
    || Math.abs(+form.createdAt - +call.createdAt) > FORM_CALL_PAIR_WINDOW_DAYS * DAY_MS) return "outside_window";
  return null;
}

export function pairJobsDiffer(form: PairFormFacts, call: PairCallFacts): boolean {
  return Boolean(form.normalized_job_no && call.normalized_job_no
    && !jobNumbersEquivalent(form.normalized_job_no, call.normalized_job_no));
}

/** Pair Forms for a Call: exactly the eligible ones (usually zero or one). Indexed by phone. */
export async function findPairFormsForCall(call: PairCallFacts, session?: ClientSession) {
  const phones = callPairPhones(call);
  if (!phones.length || !call.lead_source_company) return [];
  const forms = await getFormLeadModel().find({
    lead_source_company: call.lead_source_company as never,
    $or: [
      { normalized_phone_number: { $in: phones } },
      { "ingested_contact_snapshot.normalized_phone_number": { $in: phones } },
    ],
  }, PAIR_FORM_PROJECTION).limit(10).session(session ?? null).lean<Array<PairFormFacts & { job_no?: string; name?: string; domain_revision?: number }>>();
  return forms.filter((form) => formCallPairBlocker(form, call) === null);
}

/** Pair Calls for a Form: exactly the eligible ones (usually zero or one). Indexed by phone. */
export async function findPairCallsForForm(form: PairFormFacts, session?: ClientSession) {
  const phones = formPairPhones(form);
  if (!phones.length || !form.lead_source_company) return [];
  const calls = await getCallLeadModel().find({
    $and: [reportingEligibleCallLeadFilter()],
    lead_source_company: form.lead_source_company as never,
    $or: [
      { normalized_phone_number: { $in: phones } },
      { "ingested_contact_snapshot.normalized_phone_number": { $in: phones } },
    ],
  }, PAIR_CALL_PROJECTION).limit(10).session(session ?? null).lean<Array<PairCallFacts & { job_no?: string; domain_revision?: number }>>();
  return calls.filter((call) => formCallPairBlocker(form, call) === null);
}

export type FormCallPairView = {
  form_lead_id: string;
  call_lead_id: string;
  form_job_no: string | null;
  call_job_no: string | null;
  jobs_differ: boolean;
  /** The Booking that credits the Form (`FormLead.booked`), if any. */
  form_booking_id: string | null;
  /** The Call's own Booking, if the sale was filed on the Call (a candidate for "Move to the original Form"). */
  call_booking_id: string | null;
  /** That Booking's revision, the lock "Move to the original Form" sends. */
  call_booking_revision: number | null;
  /** "Booked through the original Form". */
  call_booked_via: string | null;
};

/**
 * The pair a Lead belongs to, for Admin reads (case detail, lead record). Returns `null` unless exactly one
 * counterpart qualifies: an ambiguous family phone never shows a pair.
 */
export async function readFormCallPair(model: "FormLead" | "CallLead", id: string): Promise<FormCallPairView | null> {
  if (model === "FormLead") {
    const form = await getFormLeadModel().findById(id, PAIR_FORM_PROJECTION).lean<PairFormFacts & { job_no?: string }>();
    if (!form) return null;
    const calls = await findPairCallsForForm(form);
    return calls.length === 1 ? withBookingRevision(pairView(form, calls[0]!)) : null;
  }
  const call = await getCallLeadModel().findById(id, PAIR_CALL_PROJECTION).lean<PairCallFacts & { job_no?: string }>();
  if (!call) return null;
  const forms = await findPairFormsForCall(call);
  return forms.length === 1 ? withBookingRevision(pairView(forms[0]!, call)) : null;
}

async function withBookingRevision(view: FormCallPairView): Promise<FormCallPairView> {
  if (!view.call_booking_id) return view;
  const booking = await BookedLead.findById(view.call_booking_id, { domain_revision: 1 }).lean<{ domain_revision?: number }>();
  return { ...view, call_booking_revision: booking ? Number(booking.domain_revision ?? 0) : null };
}

function pairView(form: PairFormFacts & { job_no?: string }, call: PairCallFacts & { job_no?: string }): FormCallPairView {
  return {
    form_lead_id: String(form._id),
    call_lead_id: String(call._id),
    form_job_no: form.job_no ?? form.normalized_job_no ?? null,
    call_job_no: call.job_no ?? call.normalized_job_no ?? null,
    jobs_differ: pairJobsDiffer(form, call),
    form_booking_id: form.booked ? String(form.booked) : null,
    call_booking_id: call.booked ? String(call.booked) : null,
    call_booking_revision: null,
    call_booked_via: call.booked_via ? String(call.booked_via) : null,
  };
}

function unique(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}
