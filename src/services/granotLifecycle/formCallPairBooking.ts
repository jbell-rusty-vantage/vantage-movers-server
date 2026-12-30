/**
 * Booking a Form–Call sibling pair (Owner 2026-12-19). Rules: `docs/knowledge/lead-lifecycle/form-call-siblings.md`.
 *
 * The rep can book the caller under a second Granot job B while the customer's original Form holds job A.
 * The Owner credits the original Form: one Booking (job B), `lead_ref` = the Form, the Call kept as
 * `closing_call_ref`, job A kept in `linked_job_nos`, and the Call marked `booked_via` (never `booked`).
 * Used by Confirm on a Granot booking case and by the "Move to the original Form" command.
 */
import mongoose, { type ClientSession } from "mongoose";
import { BookedLead } from "../../models/BookedLead";
import { getCallLeadModel } from "../../models/CallLead";
import { getFormLeadModel } from "../../models/FormLead";
import { equivalentNormalizedJobFilter, jobNumbersEquivalent, remapNormalizedJobFilter } from "../bookings/bookingIdentity";
import { leadJobNumberFilter, normalizedJobCandidates } from "../bookings/indexedJobLookup";
import { CALL_LEAD_CHANGE_PATHS, collectDocumentFieldChanges } from "../domainCommands/entityChange";
import type { AggregateMutationPlan } from "../domainCommands/entityChange";
import { reportingEligibleCallLeadFilter } from "../leads/callLeadAdmission";
import {
  findPairFormsForCall,
  PAIR_CALL_PROJECTION,
  pairJobsDiffer,
  type PairCallFacts,
  type PairFormFacts,
} from "../leads/formCallPair";
import { enqueueSheetSyncJob } from "../sheetSync/sheetSyncOutbox.service";

type PairForm = PairFormFacts & { job_no?: string | null };
type PairCall = PairCallFacts & { job_no?: string | null; domain_revision?: number | null };

export type BookingFormCallPair = Readonly<{ form: PairForm; call: PairCall; jobs_differ: boolean }>;

/**
 * The one Form–Call pair behind a booking case on `normalizedJobNo`, or `null` (also when ambiguous).
 * The Call is the case's suggested Call, or a qualified Call holding the case's job. The Form must be the
 * single eligible, unbooked, uncancelled pair Form of that Call.
 */
export async function findBookingFormCallPair(input: {
  normalized_job_no: string;
  suggested_call_id?: string | null;
  session?: ClientSession;
}): Promise<BookingFormCallPair | null> {
  const Call = getCallLeadModel();
  const session = input.session ?? null;
  const byJob = await Call.find({ $and: [reportingEligibleCallLeadFilter(), leadJobNumberFilter(input.normalized_job_no)] }, PAIR_CALL_PROJECTION)
    .limit(5).session(session).lean<PairCall[]>();
  const calls = byJob.filter((call) => jobNumbersEquivalent(call.normalized_job_no, input.normalized_job_no));
  if (input.suggested_call_id && !calls.some((call) => String(call._id) === input.suggested_call_id)) {
    const suggested = await Call.findById(input.suggested_call_id, PAIR_CALL_PROJECTION).session(session).lean<PairCall>();
    // A suggested Call holding another job is not this booking's Call.
    if (suggested && (!suggested.normalized_job_no || jobNumbersEquivalent(suggested.normalized_job_no, input.normalized_job_no))) {
      calls.push(suggested);
    }
  }
  const pairs: BookingFormCallPair[] = [];
  for (const call of calls) {
    // Sequential: inside a command these reads share one transaction session.
    const forms = (await findPairFormsForCall(call, input.session)).filter((form) => !form.booked && !form.cancelled);
    if (forms.length === 1) pairs.push({ form: forms[0]!, call, jobs_differ: pairJobsDiffer(forms[0]!, call) });
    else if (forms.length > 1) return null;
  }
  return pairs.length === 1 ? pairs[0]! : null;
}

/** Booking fields that record a pair. `bookingJob` is the Booking's own (Granot-booked) job. */
export function pairBookingFields(input: {
  pair: BookingFormCallPair;
  booking_normalized_job_no: string | null | undefined;
  via: "confirm_booking" | "move_to_original_form";
  decided_by: string;
  now: Date;
  reason?: string;
}) {
  const formJob = input.pair.form.normalized_job_no;
  const linked = formJob && !jobNumbersEquivalent(formJob, input.booking_normalized_job_no) ? [formJob] : undefined;
  return {
    closing_call_ref: new mongoose.Types.ObjectId(String(input.pair.call._id)),
    ...(linked ? { linked_job_nos: linked } : {}),
    pair_resolution: {
      kind: "form_call_pair" as const,
      jobs_differ: Boolean(linked),
      via: input.via,
      decided_by: input.decided_by,
      decided_at: input.now,
      ...(input.reason ? { reason: input.reason } : {}),
    },
  };
}

/**
 * Marks the Call "booked through the original Form" inside the command transaction and nominates its
 * Duplicate Calls row. Compare-and-swap on the Call's revision; the caller persists the returned mutation.
 */
export async function markCallBookedViaForm(input: {
  pair: BookingFormCallPair;
  booking_id: mongoose.Types.ObjectId;
  change_id: mongoose.Types.ObjectId;
  session: ClientSession;
  now: Date;
  /** Clear the Call's own Booking first (Move to the original Form); it must be `booking_id`. */
  clear_own_booking?: boolean;
}): Promise<AggregateMutationPlan> {
  const Call = getCallLeadModel();
  const callId = String(input.pair.call._id);
  const before = await Call.findById(callId).session(input.session).lean<Record<string, unknown>>();
  if (!before) throw new Error("Form–Call pair Call Lead disappeared.");
  const revision = Number(before.domain_revision ?? 0);
  const filter: Record<string, unknown> = { _id: before._id, domain_revision: revision };
  if (input.clear_own_booking) filter.booked = input.booking_id;
  else filter.$or = [{ booked: null }, { booked: { $exists: false } }];
  const set: Record<string, unknown> = { booked_via: input.booking_id };
  if (input.clear_own_booking) Object.assign(set, { over_2000: false, over_4000: false });
  // Keep Outreach on the Form: a Call with the pair marker is never worked on its own.
  if (!(before.granot_form_sibling as { form_lead_id?: unknown } | undefined)?.form_lead_id) {
    const formJob = input.pair.form.normalized_job_no ?? null;
    const callJob = input.pair.call.normalized_job_no ?? null;
    const anchorJob = formJob ?? callJob;
    if (anchorJob) {
      set.granot_form_sibling = {
        form_lead_id: new mongoose.Types.ObjectId(String(input.pair.form._id)),
        normalized_job_no: anchorJob,
        basis: "phone_source_company",
        ...(input.pair.jobs_differ ? { call_normalized_job_no: callJob, jobs_differ: true } : {}),
        linked_at: input.now,
      };
    }
  }
  const update: Record<string, unknown> = {
    $set: set,
    ...(input.clear_own_booking ? { $unset: { booked: "" } } : {}),
  };
  const result = await Call.collection.updateOne(filter, update, { session: input.session });
  if (result.matchedCount !== 1) throw new Error("DOMAIN_REVISION_CONFLICT");
  const after = await Call.findById(callId).session(input.session).lean<Record<string, unknown>>();
  await enqueueSheetSyncJob(
    { resource: "source_lead", operation: "call_lead.update", leadModel: "CallLead", leadId: callId },
    { session: input.session, createdBy: "api" },
  );
  return {
    change_id: input.change_id,
    entity: { model: "CallLead", id: callId },
    revision_before: revision,
    fields: collectDocumentFieldChanges(before, after, CALL_LEAD_CHANGE_PATHS),
  };
}

/** Bookings that also cover `normalizedJobNo` as a linked job (the Form's job A). Only booking evidence asks. */
export async function findBookingCoveringLinkedJob(normalizedJobNo: string, session?: ClientSession) {
  // Unindexed by design: asked only for Booked/Release evidence with no Booking on its own job.
  return BookedLead.findOne(remapNormalizedJobFilter(equivalentNormalizedJobFilter(normalizedJobNo), "linked_job_nos"))
    .session(session ?? null).lean().exec();
}

/** True when Vantage has a booking on this job, on its own or as a linked job. A cancelled booking counts: it was filed here. */
export async function jobHasBooking(normalizedJobNo: string): Promise<boolean> {
  return Boolean(
    (await BookedLead.exists(normalizedJobCandidates([normalizedJobNo]))) ?? (await findBookingCoveringLinkedJob(normalizedJobNo)),
  );
}

export const FORM_CALL_PAIR_DECISION_REQUIRED =
  "This caller has an original Form for the same customer. Choose the original Form (recommended) or the Call before filing.";

export type CaseFormCallPairProjection = {
  /** The Owner's rule: credit the original Form. Admin selects it by default. */
  recommended_lead: { lead_model: "FormLead"; lead_id: string };
  form: { lead_id: string; name: string | null; phone_number: string | null; job_no: string | null; submitted_at: string | null };
  call: { lead_id: string; phone_number: string | null; job_no: string | null; called_at: string | null; form_fill: boolean };
  jobs_differ: boolean;
  /** Set on a resolved or review case whose Booking still credits the Call: "Move to the original Form" applies. */
  move_to_original_form?: { booking_id: string; booking_revision: number };
};

/** The Form–Call pair shown on a booking case (read-only; Admin intake pair card). */
export async function projectCaseFormCallPair(input: {
  normalized_job_no: string;
  suggested_call_id?: string | null;
  booking?: { _id: unknown; lead_model?: string | null; lead_ref?: unknown; domain_revision?: number | null; cancelled?: unknown;
    is_referral_booking?: boolean | null } | null;
}): Promise<CaseFormCallPairProjection | undefined> {
  const bookedOnCall = input.booking?.lead_model === "CallLead" && input.booking.lead_ref && !input.booking.cancelled
    && input.booking.is_referral_booking !== true;
  if (input.booking && !bookedOnCall) return undefined;
  const pair = await findBookingFormCallPair({
    normalized_job_no: input.normalized_job_no,
    suggested_call_id: bookedOnCall ? String(input.booking!.lead_ref) : input.suggested_call_id,
  });
  if (!pair || (bookedOnCall && String(pair.call._id) !== String(input.booking!.lead_ref))) return undefined;
  const [form, call] = await Promise.all([
    getFormLeadModel().findById(pair.form._id, { name: 1, phone_number: 1, job_no: 1, createdAt: 1 })
      .lean<{ name?: string; phone_number?: string; job_no?: string; createdAt?: Date }>(),
    getCallLeadModel().findById(pair.call._id, { phone_number: 1, job_no: 1, createdAt: 1, form_fill: 1 })
      .lean<{ phone_number?: string; job_no?: string; createdAt?: Date; form_fill?: boolean }>(),
  ]);
  return {
    recommended_lead: { lead_model: "FormLead", lead_id: String(pair.form._id) },
    form: {
      lead_id: String(pair.form._id), name: form?.name ?? null, phone_number: form?.phone_number ?? null,
      job_no: form?.job_no ?? null, submitted_at: form?.createdAt?.toISOString() ?? null,
    },
    call: {
      lead_id: String(pair.call._id), phone_number: call?.phone_number ?? null, job_no: call?.job_no ?? null,
      called_at: call?.createdAt?.toISOString() ?? null, form_fill: call?.form_fill === true,
    },
    jobs_differ: pair.jobs_differ,
    ...(bookedOnCall ? { move_to_original_form: {
      booking_id: String(input.booking!._id), booking_revision: Number(input.booking!.domain_revision ?? 0),
    } } : {}),
  };
}
