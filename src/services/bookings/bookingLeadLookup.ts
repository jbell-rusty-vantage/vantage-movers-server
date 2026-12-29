import mongoose, { type ClientSession } from "mongoose";
import { BookedLead } from "../../models/BookedLead";
import { BookingLeadReconciliationCase } from "../../models/BookingLeadReconciliationCase";
import { getCallLeadModel } from "../../models/CallLead";
import { Customer } from "../../models/Customer";
import { getFormLeadModel } from "../../models/FormLead";
import { logger } from "../../logger";
import { normalizePhoneNumberForMatch } from "../../utils/phone";
import { normalizeJobNo, normalizeSubmissionLid } from "./bookingIdentity";
import { leadSourceLabel } from "./bookingSource";
import { leadJobNumberFilter } from "./indexedJobLookup";

/**
 * Finds the lead of a booking that must save either way (`lead_type: "Auto"`), and the leads worth suggesting.
 * It only reads. It never creates or changes a lead, and it never links on a phone number (Owner, 2026-12-29).
 */
export type LeadModelName = "FormLead" | "CallLead";
export type LeadMatch = "lead_id" | "job_number" | "phone";

/** Why an existing lead can't take a booking. Also the rule Connect uses. */
export type LeadProblem = "lead_cancelled" | "lead_already_booked" | "duplicate_lead" | "bad_lead" | "lead_not_qualified";
export type NoLeadReason = LeadProblem | "no_lead_found" | "lead_id_not_found" | "several_leads" | "matching_unavailable";

type LeadState = {
  cancelled?: unknown;
  booked?: unknown;
  duplicate?: unknown;
  bad_lead?: unknown;
  created_on_unmatched?: unknown;
};

export type LeadDocument = LeadState & {
  _id: unknown;
  name?: string | null;
  phone_number?: string | null;
  job_no?: string | null;
  timestamp?: Date | string | null;
  createdAt?: Date | string | null;
  source_company?: unknown;
  crm_source_label_snapshot?: unknown;
  source_granularity_label_snapshot?: unknown;
  source_company_label_snapshot?: unknown;
};

export type FoundLead = { model: LeadModelName; lead: LeadDocument; matched_by: LeadMatch[] };

export type LeadSummary = {
  lead_model: LeadModelName;
  lead_id: string;
  name: string | null;
  phone_number: string | null;
  job_no: string | null;
  source: string | null;
  received_at: string | null;
  matched_by: LeadMatch[];
};

export type BookingLeadChoice =
  | { lead: FoundLead; reason: null; suggestions: [] }
  | { lead: null; reason: NoLeadReason; suggestions: FoundLead[] };

const MAX_SUGGESTIONS = 3;
const QUERY_LIMIT = 25;

export function leadProblem(lead: LeadState, model: LeadModelName): LeadProblem | null {
  // A cancelled lead keeps `booked`, so cancelled is checked first.
  if (lead.cancelled) return "lead_cancelled";
  if (lead.booked) return "lead_already_booked";
  if (lead.duplicate === true) return "duplicate_lead";
  if (model === "FormLead" && lead.bad_lead != null && lead.bad_lead !== "") return "bad_lead";
  if (model === "CallLead" && lead.created_on_unmatched === true) return "lead_not_qualified";
  return null;
}

/**
 * The Owner's rules. A lead ID he typed decides alone. Without one, the only available lead with this job number
 * links; a Form Lead wins over Call Leads on the same job (Owner, 2026-10-28). Everything else is a suggestion.
 */
export function chooseBookingLead(found: readonly FoundLead[], leadIdGiven: boolean): BookingLeadChoice {
  const available = found.filter((entry) => !leadProblem(entry.lead, entry.model));
  const suggest = (entries: readonly FoundLead[]) =>
    [...entries].sort((a, b) => receivedAt(b.lead) - receivedAt(a.lead)).slice(0, MAX_SUGGESTIONS);
  const decide = (method: LeadMatch, none: NoLeadReason): BookingLeadChoice => {
    const matches = found.filter((entry) => entry.matched_by.includes(method));
    const usable = available.filter((entry) => entry.matched_by.includes(method));
    const forms = usable.filter((entry) => entry.model === "FormLead");
    const only = forms.length === 1 ? forms[0] : usable.length === 1 ? usable[0] : undefined;
    if (only) return { lead: only, reason: null, suggestions: [] };
    if (usable.length > 1) return { lead: null, reason: "several_leads", suggestions: suggest(usable) };
    return {
      lead: null,
      reason: matches[0] ? leadProblem(matches[0].lead, matches[0].model)! : none,
      suggestions: suggest(available),
    };
  };
  return leadIdGiven ? decide("lead_id", "lead_id_not_found") : decide("job_number", "no_lead_found");
}

export async function findBookingLeads(input: {
  leadId?: string;
  jobNo?: string | null;
  phone?: string | null;
}): Promise<FoundLead[]> {
  const Form = getFormLeadModel();
  const Call = getCallLeadModel();
  const leadId = input.leadId?.trim();
  const isMongoId = Boolean(leadId && /^[0-9a-f]{24}$/i.test(leadId));
  const lid = isMongoId ? undefined : normalizeSubmissionLid(leadId);
  const job = normalizeJobNo(input.jobNo);
  const phone = normalizePhoneNumberForMatch(input.phone ?? undefined);
  const read = async (match: LeadMatch, model: LeadModelName, filter: Record<string, unknown>) => {
    const query = model === "FormLead" ? Form.find(filter) : Call.find(filter);
    const docs = await query.sort({ createdAt: -1 }).limit(QUERY_LIMIT).lean().exec();
    return docs.map((lead) => ({ match, model, lead: lead as unknown as LeadDocument }));
  };
  const rows = (await Promise.all([
    ...(isMongoId ? [read("lead_id", "FormLead", { _id: leadId }), read("lead_id", "CallLead", { _id: leadId })] : []),
    ...(lid ? [read("lead_id", "FormLead", { normalized_lid: lid })] : []),
    ...(job ? [read("job_number", "FormLead", leadJobNumberFilter(job)), read("job_number", "CallLead", leadJobNumberFilter(job))] : []),
    ...(phone
      ? [
          read("phone", "FormLead", { normalized_phone_number: phone }),
          read("phone", "CallLead", {
            $or: [
              { normalized_phone_number: phone },
              { "ingested_contact_snapshot.normalized_phone_number": phone },
              { "granot_contact_snapshot.normalized_phone_number": phone },
            ],
          }),
        ]
      : []),
  ])).flat();
  const found = new Map<string, FoundLead>();
  for (const { match, model, lead } of rows) {
    const key = `${model}:${String(lead._id)}`;
    const entry = found.get(key) ?? { model, lead, matched_by: [] };
    if (!entry.matched_by.includes(match)) entry.matched_by.push(match);
    found.set(key, entry);
  }
  return [...found.values()];
}

export function summarizeLead(entry: FoundLead): LeadSummary {
  const at = receivedAt(entry.lead);
  return {
    lead_model: entry.model,
    lead_id: String(entry.lead._id),
    name: entry.lead.name?.trim() || null,
    phone_number: entry.lead.phone_number?.trim() || null,
    job_no: entry.lead.job_no?.trim() || null,
    source: leadSourceLabel(entry.lead) ?? null,
    received_at: at ? new Date(at).toISOString() : null,
    matched_by: entry.matched_by,
  };
}

/** Leads worth offering on a saved booking's own page. Suggestions are optional, so a failed lookup offers none. */
export async function suggestLeadsForBooking(booking: {
  _id: unknown;
  job_no?: string | null;
  customer?: unknown;
}, canLink: (lead: LeadDocument) => boolean = () => true): Promise<LeadSummary[]> {
  try {
    const pendingCase = await BookingLeadReconciliationCase.findOne({ booking: booking._id as mongoose.Types.ObjectId })
      .select({ "submission.phone_number": 1 }).lean().exec();
    const customerId = (booking.customer as { _id?: unknown } | null | undefined)?._id ?? booking.customer;
    const customer = customerId
      ? await Customer.findById(customerId).select({ phone_number: 1 }).lean().exec()
      : null;
    const casePhone = normalizePhoneNumberForMatch(pendingCase?.submission?.phone_number ?? undefined);
    const found = (await findBookingLeads({ jobNo: booking.job_no, phone: casePhone ?? customer?.phone_number }))
      .filter((entry) => canLink(entry.lead));
    const choice = chooseBookingLead(found, false);
    return (choice.lead ? [choice.lead] : choice.suggestions).map(summarizeLead);
  } catch (error) {
    logger.warn({ msg: "booking.lead_suggestions_unavailable", booking_id: String(booking._id), err: error });
    return [];
  }
}

/** The lookup ran outside the transaction, so the chosen lead is read again inside it. */
export async function recheckChosenLead(entry: FoundLead, session?: ClientSession): Promise<LeadProblem | "lead_id_not_found" | null> {
  const id = String(entry.lead._id);
  const lead = entry.model === "FormLead"
    ? await getFormLeadModel().findById(id).session(session ?? null).lean().exec()
    : await getCallLeadModel().findById(id).session(session ?? null).lean().exec();
  if (!lead) return "lead_id_not_found";
  const problem = leadProblem(lead as LeadState, entry.model);
  if (problem) return problem;
  const held = await BookedLead.exists({ lead_ref: id, lead_model: entry.model }).session(session ?? null);
  return held ? "lead_already_booked" : null;
}

function receivedAt(lead: LeadDocument): number {
  const value = lead.timestamp ?? lead.createdAt;
  const time = value ? new Date(value).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
}
