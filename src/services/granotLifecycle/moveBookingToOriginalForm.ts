/**
 * Move to the original Form (Owner 2026-12-19). Rules: `docs/knowledge/lead-lifecycle/form-call-siblings.md`.
 *
 * A Booking filed on a Call whose customer also has an original Form (a Form–Call sibling pair) is moved so
 * the Form is credited: `lead_ref` → the Form, the Call kept as `closing_call_ref`, the Form's job kept in
 * `linked_job_nos`, the Call's `booked` cleared and `booked_via` set. One Booking, one deposit, before and
 * after. Owner-only, idempotent, one Booking per call. Used for the backfill of past pairs, one row at a time.
 */
import { createHash } from "node:crypto";
import mongoose, { type ClientSession } from "mongoose";
import { getGranotLifecycleFlags, type GranotLifecycleFlags } from "../../config/domain/granotLifecycle";
import { BookedLead } from "../../models/BookedLead";
import { DomainCommandExecution } from "../../models/DomainCommandExecution";
import { getFormLeadModel } from "../../models/FormLead";
import { newObjectIdHex, toObjectId } from "../../utils/objectId";
import { canonicalJson } from "../durableWork/checksum";
import type { DurableActor } from "../durableWork/types";
import {
  BOOKED_LEAD_CHANGE_PATHS,
  collectDocumentFieldChanges,
  FORM_LEAD_CHANGE_PATHS,
  persistEntityChangeMutations,
} from "../domainCommands/entityChange";
import { executeIdempotentCanonicalCommand } from "../domainCommands/idempotency";
import { assertOwnerCommandIdempotencyKey, type CanonicalCommandContext } from "../domainCommands/types";
import { finalizeSheetSync, persistSheetSyncIntent } from "../sheetSync";
import type { GranotLifecycleMoveToOriginalFormCommandInput } from "../../validation/v1/granotLifecycle.validation";
import { updateBookingSheetIntent } from "./confirmAttachment";
import { GRANOT_LIFECYCLE_ERROR_CODES, GranotLifecycleError } from "./errors";
import { findBookingFormCallPair, markCallBookedViaForm, pairBookingFields } from "./formCallPairBooking";

export const MOVE_TO_ORIGINAL_FORM_COMMAND_NAME = "moveBookingToOriginalForm";
export const MOVE_TO_ORIGINAL_FORM_OWNER_NOTICE =
  "The booking now credits the original Form. The Call shows \"Booked through the original Form\". Master Leads and Master Booked will update.";

export type MoveBookingToOriginalFormInput = GranotLifecycleMoveToOriginalFormCommandInput & {
  booking_id: string;
  idempotency_key: string;
  owner: DurableActor;
  request_id?: string;
};

export type MoveBookingToOriginalFormResult = {
  booking_id: string;
  booking_revision: number;
  outcome: "moved" | "already_satisfied";
  command_execution_id: string;
  form_lead_id: string;
  call_lead_id: string;
  entity_refs: Array<{ model: string; id: string }>;
  replayed: boolean;
  owner_notice: string;
};

export async function moveBookingToOriginalForm(
  input: MoveBookingToOriginalFormInput,
  options: { flags?: GranotLifecycleFlags } = {},
): Promise<MoveBookingToOriginalFormResult> {
  assertOwnerCommandIdempotencyKey(input.idempotency_key);
  if (input.owner.actor_type !== "owner" || input.owner.actor_role !== "owner" || input.owner.origin !== "vantage_admin") {
    throw lifecycle("Owner authority is required", "OWNER_REQUIRED", 403, input.request_id);
  }
  const body = {
    expected_booking_revision: input.expected_booking_revision,
    ...(input.reason ? { reason: input.reason.trim() } : {}),
  };
  const context: CanonicalCommandContext = {
    command_id: newObjectIdHex(),
    idempotency_key: input.idempotency_key,
    payload_checksum: createHash("sha256").update(canonicalJson({
      command_name: MOVE_TO_ORIGINAL_FORM_COMMAND_NAME, booking_id: input.booking_id, validated_body: body,
    })).digest("hex"),
    actor: input.owner,
    initiator: input.owner,
    provenance: {
      origin: "vantage_admin", run_id: null, source_receipt_id: null, source_connection_key: null,
      observation_id: null, decision_id: null, case_id: null, discrepancy_id: null,
    },
  };
  const changeIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
  const outcome = await executeIdempotentCanonicalCommand({
    command_name: MOVE_TO_ORIGINAL_FORM_COMMAND_NAME,
    context,
    operation: ({ session, now, command_execution_id }) => applyMove({
      input, flags: options.flags ?? getGranotLifecycleFlags(), session, now, command_execution_id, context, change_ids: changeIds,
    }),
  });
  const execution = await DomainCommandExecution.findOne({
    origin: "vantage_admin", command_name: MOVE_TO_ORIGINAL_FORM_COMMAND_NAME, idempotency_key: input.idempotency_key,
  }).select({ _id: 1 }).lean().exec();
  const booking = await BookedLead.findById(input.booking_id).select({ domain_revision: 1 }).lean().exec();
  if (!execution || !booking) throw new Error("Committed Move to the original Form evidence could not be reloaded.");
  const formId = outcome.result.entity_refs.find((row) => row.model === "FormLead")!.id;
  const callId = outcome.result.entity_refs.find((row) => row.model === "CallLead")!.id;
  const already = outcome.result.warnings.includes("already_satisfied");
  if (!outcome.replayed && !already) {
    await finalizeSheetSync({ ...updateBookingSheetIntent({ referral: false, leadless: false }), bookingId: input.booking_id });
    await finalizeSheetSync({ resource: "source_lead", operation: "call_lead.update", leadModel: "CallLead", leadId: callId });
  }
  return {
    booking_id: input.booking_id,
    booking_revision: booking.domain_revision,
    outcome: already ? "already_satisfied" : "moved",
    command_execution_id: String(execution._id),
    form_lead_id: formId,
    call_lead_id: callId,
    entity_refs: outcome.result.entity_refs.map((row) => ({ ...row })),
    replayed: outcome.replayed,
    owner_notice: MOVE_TO_ORIGINAL_FORM_OWNER_NOTICE,
  };
}

async function applyMove(input: {
  input: MoveBookingToOriginalFormInput;
  flags: GranotLifecycleFlags;
  session: ClientSession;
  now: Date;
  command_execution_id: mongoose.Types.ObjectId;
  context: CanonicalCommandContext;
  change_ids: mongoose.Types.ObjectId[];
}) {
  const { session, now } = input;
  const requestId = input.input.request_id;
  if (!input.flags.booking_commands_enabled) throw lifecycle("Granot Booking commands are disabled", "POLICY_BLOCKED", 422, requestId);
  const bookingBefore = await BookedLead.findById(input.input.booking_id).session(session).lean().exec();
  if (!bookingBefore) throw lifecycle("Booking not found", "CASE_NOT_FOUND", 404, requestId);
  // Already moved: the same Booking credits a Form and names its closing Call.
  if (bookingBefore.lead_model === "FormLead" && bookingBefore.closing_call_ref && bookingBefore.pair_resolution) {
    return {
      entity_refs: refs(bookingBefore._id, String(bookingBefore.lead_ref), String(bookingBefore.closing_call_ref)),
      warnings: ["already_satisfied"],
    };
  }
  if (bookingBefore.domain_revision !== input.input.expected_booking_revision) {
    throw lifecycle("Booking revision changed", "DOMAIN_REVISION_CONFLICT", 409, requestId);
  }
  if (bookingBefore.lead_model !== "CallLead" || !bookingBefore.lead_ref || bookingBefore.is_referral_booking
    || bookingBefore.cancelled || !bookingBefore.normalized_job_no) {
    throw lifecycle("Only an uncancelled Booking filed on a Call can move to its original Form", "IDENTITY_CONFLICT", 409, requestId);
  }
  const pair = await findBookingFormCallPair({
    normalized_job_no: bookingBefore.normalized_job_no,
    suggested_call_id: String(bookingBefore.lead_ref),
    session,
  });
  if (!pair || String(pair.call._id) !== String(bookingBefore.lead_ref)) {
    throw lifecycle("No single eligible, unbooked original Form matches this Call (same phone and Lead Source Company within 45 days)",
      "IDENTITY_CONFLICT", 409, requestId);
  }
  const formId = String(pair.form._id);
  const formBefore = await getFormLeadModel().findById(formId).session(session).lean<Record<string, unknown>>();
  if (!formBefore) throw lifecycle("Original Form disappeared", "IDENTITY_CONFLICT", 409, requestId);

  const pairFields = pairBookingFields({
    pair, booking_normalized_job_no: bookingBefore.normalized_job_no, via: "move_to_original_form",
    decided_by: input.input.owner.actor_id, now, reason: input.input.reason?.trim(),
  });
  const bookingWrite = await BookedLead.collection.updateOne(
    { _id: bookingBefore._id, domain_revision: bookingBefore.domain_revision, lead_model: "CallLead", lead_ref: bookingBefore.lead_ref },
    { $set: { lead_ref: toObjectId(formId), lead_model: "FormLead", ...pairFields } },
    { session },
  );
  if (bookingWrite.matchedCount !== 1) throw lifecycle("Booking revision changed", "DOMAIN_REVISION_CONFLICT", 409, requestId);
  const bookingAfter = await BookedLead.findById(bookingBefore._id).session(session).lean().exec();

  const formWrite = await getFormLeadModel().collection.updateOne(
    {
      _id: toObjectId(formId),
      domain_revision: Number(formBefore.domain_revision ?? 0),
      duplicate: { $ne: true },
      bad_lead: { $in: [null, ""] },
      $and: [
        { $or: [{ booked: null }, { booked: { $exists: false } }] },
        { $or: [{ cancelled: null }, { cancelled: { $exists: false } }] },
      ],
    },
    { $set: { booked: bookingBefore._id, over_2000: Boolean(bookingBefore.over_2000), over_4000: Boolean(bookingBefore.over_4000) } },
    { session },
  );
  if (formWrite.matchedCount !== 1) throw lifecycle("Original Form changed", "DOMAIN_REVISION_CONFLICT", 409, requestId);
  const formAfter = await getFormLeadModel().findById(formId).session(session).lean<Record<string, unknown>>();

  const callMutation = await markCallBookedViaForm({
    pair, booking_id: bookingBefore._id, change_id: input.change_ids[2]!, session, now, clear_own_booking: true,
  });
  await persistEntityChangeMutations({
    session, now, command_name: MOVE_TO_ORIGINAL_FORM_COMMAND_NAME, command_execution_id: input.command_execution_id,
    context: input.context,
    mutations: [
      {
        change_id: input.change_ids[0]!, entity: { model: "BookedLead", id: String(bookingBefore._id) },
        revision_before: Number(bookingBefore.domain_revision ?? 0),
        fields: collectDocumentFieldChanges(bookingBefore as Record<string, unknown>, bookingAfter as Record<string, unknown>, BOOKED_LEAD_CHANGE_PATHS),
      },
      {
        change_id: input.change_ids[1]!, entity: { model: "FormLead", id: formId },
        revision_before: Number(formBefore.domain_revision ?? 0),
        fields: collectDocumentFieldChanges(formBefore, formAfter, FORM_LEAD_CHANGE_PATHS),
      },
      callMutation,
    ],
  });
  await persistSheetSyncIntent({
    ...updateBookingSheetIntent({ referral: false, leadless: false }), bookingId: String(bookingBefore._id),
  }, session);
  return { entity_refs: refs(bookingBefore._id, formId, String(pair.call._id)), warnings: [] as string[] };
}

function refs(bookingId: unknown, formId: string, callId: string) {
  return [
    { model: "BookedLead", id: String(bookingId) },
    { model: "FormLead", id: formId },
    { model: "CallLead", id: callId },
  ];
}

function lifecycle(message: string, key: keyof typeof GRANOT_LIFECYCLE_ERROR_CODES, status: number, requestId?: string) {
  return new GranotLifecycleError(message, GRANOT_LIFECYCLE_ERROR_CODES[key], status, requestId);
}
