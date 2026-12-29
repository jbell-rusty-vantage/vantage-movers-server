import type { ClientSession, Types } from "mongoose";
import type { BookingLeadReconciliationReason, LocalType } from "../../config/domain";
import { logger } from "../../logger";
import { BookingLeadReconciliationCase } from "../../models/BookingLeadReconciliationCase";
import type { CreateAutoBookingInput } from "../../validation/v1.validation";
import { deriveBookedLeadAgentAllocations } from "../agents";
import { recordBookingDailyOperationsFact } from "../dailyOperations/recordDomainFacts";
import { getLinkedLead } from "../leads";
import { finalizeSheetSync } from "../sheetSync";
import { V1ServiceError } from "../v1ServiceError";
import {
  createBookedLeadInTransaction,
  finalizeBookedLeadCreateAfterCommit,
  populateBookedLead,
} from "./bookedLead.service";
import { jobNumbersEquivalent, normalizeJobNo } from "./bookingIdentity";
import {
  chooseBookingLead,
  findBookingLeads,
  recheckChosenLead,
  suggestLeadsForBooking,
  summarizeLead,
  type BookingLeadChoice,
  type FoundLead,
  type LeadSummary,
  type NoLeadReason,
} from "./bookingLeadLookup";
import { BOOKING_SOURCE_NOT_PROVIDED, bookingSourceGranularity, leadSourceLabel, resolveBookingSourceLabel } from "./bookingSource";
import { createLeadlessBookingInTransaction } from "./leadlessBooking.service";
import { assertLeadBookableForNewBooking } from "./newBookingGuard";

/**
 * A booking that always saves (Owner, 2026-12-28). A lead problem never refuses it: the booking is saved without a
 * lead, with the reason and any lead worth linking later. It refuses only a missing field, an unknown agent or
 * merchant, and a job number that already has a booking. It never creates a lead and never changes a lead's source.
 */
export type LeadResult = {
  linked: boolean;
  reason: NoLeadReason | null;
  lead: LeadSummary | null;
  suggestions: LeadSummary[];
  differences: Array<{ field: "job_number" | "source"; booking: string; lead: string }>;
};

const CASE_REASONS: Record<NoLeadReason, BookingLeadReconciliationReason> = {
  no_lead_found: "no_match",
  lead_id_not_found: "no_match",
  bad_lead: "no_match",
  lead_not_qualified: "no_match",
  several_leads: "multiple_matches",
  lead_already_booked: "lead_already_booked",
  lead_cancelled: "lead_cancelled",
  duplicate_lead: "duplicate_lead",
  matching_unavailable: "matching_unavailable",
};

export async function createAutoBookingInTransaction(
  input: CreateAutoBookingInput,
  tx: { session?: ClientSession; now: Date },
  deps: { findLeads?: typeof findBookingLeads } = {},
) {
  await assertLeadBookableForNewBooking({ lead: { _id: "pending" }, jobNo: input.job_no, session: tx.session });
  const warnings: string[] = [];
  if (input.binder_amount > input.deposit_amount) warnings.push("The binder is larger than the deposit");
  const source = await resolveTypedSource(input.source_granularity_label, warnings, tx.session);
  const choice = await chooseLead(input, tx.session, deps.findLeads ?? findBookingLeads);
  return choice.lead
    ? saveLinked(input, choice.lead, source, warnings, tx)
    : saveWithoutLead(input, choice, source, warnings, tx);
}

/** Later the cron may link by job number. Not after a typed ID, which decides alone, nor a lead we just refused. */
function mayRetry(input: CreateAutoBookingInput, reason: NoLeadReason): boolean {
  return !input.lead_id?.trim() && (reason === "no_lead_found" || reason === "matching_unavailable");
}

async function chooseLead(
  input: CreateAutoBookingInput,
  session: ClientSession | undefined,
  findLeads: typeof findBookingLeads,
): Promise<BookingLeadChoice> {
  const leadId = input.lead_id?.trim();
  let found: FoundLead[];
  try {
    // Outside the transaction on purpose: a failed read here must not abort the booking.
    found = await findLeads({ leadId, jobNo: input.job_no, phone: input.customer_phone });
  } catch (error) {
    logger.error({ msg: "booking.lead_lookup_failed", workflow: "booking_create", job_no: input.job_no, err: error });
    return { lead: null, reason: "matching_unavailable", suggestions: [] };
  }
  const choice = chooseBookingLead(found, Boolean(leadId));
  if (!choice.lead) return choice;
  const problem = await recheckChosenLead(choice.lead, session);
  return problem ? { lead: null, reason: problem, suggestions: [] } : choice;
}

/** A source we can't place is not a reason to lose the sale. */
async function resolveTypedSource(label: string | undefined, warnings: string[], session?: ClientSession) {
  if (!label) return undefined;
  try {
    return await resolveBookingSourceLabel(label, session);
  } catch (error) {
    if (!(error instanceof V1ServiceError)) throw error;
    warnings.push(`The source "${label}" isn't one of ours, so it was not saved`);
    return undefined;
  }
}

type TypedSource = Awaited<ReturnType<typeof resolveTypedSource>>;

function leadDifferences(booking: { job_no?: string | null; source?: string }, lead: LeadSummary): LeadResult["differences"] {
  const differences: LeadResult["differences"] = [];
  if (lead.job_no && booking.job_no && !jobNumbersEquivalent(normalizeJobNo(lead.job_no), normalizeJobNo(booking.job_no))) {
    differences.push({ field: "job_number", booking: booking.job_no, lead: lead.job_no });
  }
  if (lead.source && booking.source && booking.source !== lead.source) {
    differences.push({ field: "source", booking: booking.source, lead: lead.source });
  }
  return differences;
}

async function saveLinked(
  input: CreateAutoBookingInput,
  chosen: FoundLead,
  source: TypedSource,
  warnings: string[],
  tx: { session?: ClientSession; now: Date },
) {
  const leadId = String(chosen.lead._id);
  const lead = await getLinkedLead(chosen.model, leadId, tx.session);
  const summary = summarizeLead(chosen);
  const typedLabel = source ? String(source.granularity.crm_label) : undefined;
  const differences = leadDifferences({ job_no: input.job_no, source: typedLabel }, summary);
  const jobDiffers = differences.some((entry) => entry.field === "job_number");
  const sourceDiffers = Boolean(typedLabel) && typedLabel !== summary.source;
  const jobNoOverrideReason = jobDiffers ? `Filed with this lead's ID. The lead's own job number is ${summary.job_no}.` : undefined;

  const bookingInput = {
    book_date: input.book_date,
    job_no: input.job_no,
    lead_ref: leadId,
    lead_model: chosen.model,
    agent_allocations: deriveBookedLeadAgentAllocations(input),
    total_binder_amount: input.binder_amount,
    deposit_amount: input.deposit_amount,
    merchant: input.merchant,
    source: leadSourceLabel(chosen.lead) ?? BOOKING_SOURCE_NOT_PROVIDED,
    local: input.local ?? (lead.local as LocalType | undefined),
    submission_id: input.submission_id,
    customer_name: input.customer_name,
    customer_phone: input.customer_phone,
    refuse_existing_booking: true,
    booking_origin: "owner_booking" as const,
    ...(jobNoOverrideReason ? { job_no_override_reason: jobNoOverrideReason } : {}),
    preserve_lead: true,
  };
  const pending = await createBookedLeadInTransaction(
    {
      ...bookingInput,
      // A typed source belongs to the booking alone. The lead keeps its source and its cost.
      ...(source && sourceDiffers
        ? {
            stated_source: {
              source: String(source.company.company_slug),
              source_granularity: bookingSourceGranularity(source, "booking_input", tx.now),
            },
          }
        : {}),
    },
    tx,
  );
  const bookingId = String(pending.outcome.bookingId);
  const allWarnings = [...warnings, ...pending.warnings];
  return {
    result: undefined as unknown,
    warnings: allWarnings,
    entity_refs: [
      { model: "BookedLead", id: bookingId },
      { model: chosen.model, id: leadId },
    ],
    mutations: [
      {
        entity: { model: "BookedLead" as const, id: bookingId },
        revision_before: 0,
        fields: [
          { path: "job_no", after: input.job_no },
          { path: "lead_ref", after: leadId },
          { path: "lead_model", after: chosen.model },
          { path: "booking_origin", after: "owner_booking" },
          ...(jobNoOverrideReason ? [{ path: "job_no_override_reason", after: jobNoOverrideReason }] : []),
          ...(source && sourceDiffers ? [{ path: "source_granularity.label", after: typedLabel }] : []),
        ],
      },
      {
        entity: { model: chosen.model, id: leadId },
        revision_before: Number(lead.domain_revision ?? 0),
        fields: [{ path: "booked", after: bookingId }],
      },
    ],
    finalize: async () => ({
      ...(await finalizeBookedLeadCreateAfterCommit(bookingInput, pending.merchant, allWarnings, pending.outcome)),
      lead_result: { linked: true, reason: null, lead: summary, suggestions: [], differences } satisfies LeadResult,
    }),
  };
}

async function saveWithoutLead(
  input: CreateAutoBookingInput,
  choice: Extract<BookingLeadChoice, { lead: null }>,
  source: TypedSource,
  warnings: string[],
  tx: { session?: ClientSession; now: Date },
) {
  const pending = await createLeadlessBookingInTransaction(
    {
      book_date: input.book_date,
      job_no: input.job_no,
      ...(source ? { source_granularity_label: String(source.granularity.crm_label) } : {}),
      customer_name: input.customer_name,
      customer_phone: input.customer_phone,
      agent: input.agent,
      split_agent: input.split_agent,
      total_binder_amount: input.binder_amount,
      deposit_amount: input.deposit_amount,
      merchant: input.merchant,
      local: input.local,
    },
    tx,
    { reason: CASE_REASONS[choice.reason], shown: { reason: choice.reason, retry: mayRetry(input, choice.reason) } },
  );
  const bookingId = pending.booking._id.toString();
  const allWarnings = [...warnings, ...pending.warnings];
  return {
    result: undefined as unknown,
    warnings: allWarnings,
    entity_refs: [{ model: "BookedLead" as const, id: bookingId }],
    mutations: [
      {
        entity: { model: "BookedLead" as const, id: bookingId },
        revision_before: 0,
        fields: [
          { path: "job_no", after: input.job_no },
          { path: "is_leadless_booking", after: true },
          { path: "booking_origin", after: "owner_booking" },
        ],
      },
    ],
    finalize: async () => {
      await finalizeSheetSync(pending.sheetJob);
      await recordBookingDailyOperationsFact({
        bookingId,
        bookingKind: "leadless",
        customer_name: input.customer_name,
        job_no: input.job_no,
        source_company: pending.booking.source ?? null,
      });
      const booking = await populateBookedLead(pending.booking._id);
      return {
        booking,
        message: "Booking saved without a lead.",
        warnings: allWarnings,
        total_binder_amount: booking.total_binder_amount,
        reconciliation_case_id: pending.reconciliation_case_id,
        lead_result: {
          linked: false,
          reason: choice.reason,
          lead: null,
          suggestions: choice.suggestions.map(summarizeLead),
          differences: [],
        } satisfies LeadResult,
      };
    },
  };
}

/** A retry after a lost response: the result is read back from the saved booking. */
export async function replayedLeadResult(booking: {
  _id: unknown;
  job_no?: string | null;
  customer?: unknown;
  lead_ref?: unknown;
  lead_model?: unknown;
  source_granularity?: { label?: string | null } | null;
}): Promise<LeadResult> {
  if (booking.lead_ref && (booking.lead_model === "FormLead" || booking.lead_model === "CallLead")) {
    const lead = await getLinkedLead(booking.lead_model, String(booking.lead_ref as Types.ObjectId));
    const summary = summarizeLead({ model: booking.lead_model, lead: lead.toObject(), matched_by: [] });
    const differences = leadDifferences({ job_no: booking.job_no, source: booking.source_granularity?.label ?? undefined }, summary);
    return { linked: true, reason: null, lead: summary, suggestions: [], differences };
  }
  const pendingCase = await BookingLeadReconciliationCase.findOne({ booking: booking._id as Types.ObjectId })
    .select({ match_attempts: { $slice: 1 } }).lean().exec();
  const shown = pendingCase?.match_attempts?.[0]?.reason;
  const reason = shown && shown in CASE_REASONS ? (shown as NoLeadReason) : "no_lead_found";
  return { linked: false, reason, lead: null, suggestions: await suggestLeadsForBooking(booking), differences: [] };
}
