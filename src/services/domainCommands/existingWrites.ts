import { V1ServiceError } from "../v1ServiceError";
import mongoose from "mongoose";
import { BookedLead } from "../../models/BookedLead";
import { getFormLeadModel } from "../../models/FormLead";
import { granotDeliveryStatus } from "../crm/formLeadDelivery";
import { NotFoundError } from "../errors";
import { toObjectId } from "../../utils/objectId";
import {
  createBookedLeadSchema,
  createCancelledLeadSchema,
  createFormLeadSchema,
  createLeadlessBookingSchema,
  createReferralBookingSchema,
  updateBookedLeadSchema,
  updateCallLeadSchema,
  updateCancelledLeadSchema,
  updateFormLeadSchema,
} from "../../validation/v1.validation";
import {
  createBookedLeadInTransaction,
  finalizeBookedLeadCreateAfterCommit,
  populateBookedLead,
  updateBookedLeadInTransaction,
  deleteBookedLeadInTransaction,
} from "../bookings/bookedLead.service";
import { replayedLeadResult } from "../bookings/autoBooking.service";
import { createBookedLeadFromSourceInTransaction } from "../bookings/bookedLeadFromSource.service";
import { BookingLeadReconciliationCase } from "../../models/BookingLeadReconciliationCase";
import { createLeadlessBookingInTransaction } from "../bookings/leadlessBooking.service";
import { createReferralBookingInTransaction } from "../bookings/referralBooking.service";
import {
  createOwnerBackfillBookingInTransaction,
  ownerBackfillBookingSchema,
} from "../bookings/ownerBackfillBooking.service";
import { createCancelledLeadInTransaction } from "../cancellations/cancelledLead.service";
import {
  deleteCancelledLeadInTransaction,
  updateCancelledLeadInTransaction,
} from "../cancellations/cancelledLead.service";
import { getLinkedLead } from "../leads";
import {
  beginCallLeadRemoval,
  completeCallLeadIngestion,
  correctCallLead,
} from "../leads/callLead.service";
import {
  acceptedFormLeadIngestion,
  beginFormLeadIngestion,
  beginFormLeadRemoval,
  completeFormLeadIngestion,
  correctFormLead,
  type FormLeadIngestionResult,
} from "../leads/formLead.service";
import {
  deriveFormLeadIngestionOrigin,
} from "../leads/leadIngestionProvenance";
import {
  recordBookingDailyOperationsFact,
  recordCancellationDailyOperationsFact,
} from "../dailyOperations/recordDomainFacts";
import { finalizeSheetSync, finalizeSheetSyncDelete } from "../sheetSync";

import { wakeLeadLinksAfterLeadCommand } from "../numberActivity/leadLinkJobs";
import {
  BOOKED_LEAD_CHANGE_PATHS,
  CALL_LEAD_CHANGE_PATHS,
  CANCELLED_LEAD_CHANGE_PATHS,
  collectDocumentFieldChanges,
  FORM_LEAD_CHANGE_PATHS,
  persistEntityChangeMutations,
  type AggregateMutationPlan,
} from "./entityChange";
import { executeCanonicalCommandWithPostCommit } from "./idempotency";
import type {
  CanonicalCommandContext,
  CanonicalCommandOperationInput,
  CompatibilityCanonicalCommandResult,
} from "./types";

function preallocatedChangeIds(count: number): mongoose.Types.ObjectId[] {
  return Array.from({ length: count }, () => new mongoose.Types.ObjectId());
}

function assignChangeIds(
  mutations: Array<Omit<AggregateMutationPlan, "change_id">>,
  changeIds: mongoose.Types.ObjectId[],
): AggregateMutationPlan[] {
  return mutations.map((mutation, index) => ({
    ...mutation,
    change_id: changeIds[index] ?? new mongoose.Types.ObjectId(),
  }));
}

async function persistPlannedMutations(
  command_name: string,
  context: CanonicalCommandContext,
  tx: CanonicalCommandOperationInput,
  mutations: Array<Omit<AggregateMutationPlan, "change_id">>,
  changeIds: mongoose.Types.ObjectId[],
): Promise<void> {
  await persistEntityChangeMutations({
    session: tx.session,
    now: tx.now,
    command_name,
    command_execution_id: tx.command_execution_id,
    context,
    mutations: assignChangeIds(mutations, changeIds),
  });
}

function createFields(
  document: { toObject(): Record<string, unknown> } | Record<string, unknown>,
  paths: readonly string[],
): Array<{ path: string; before?: unknown; after?: unknown }> {
  const after =
    typeof (document as { toObject?: () => Record<string, unknown> }).toObject ===
    "function"
      ? (document as { toObject: () => Record<string, unknown> }).toObject()
      : (document as Record<string, unknown>);
  return collectDocumentFieldChanges(null, after, paths);
}

export async function runExistingCreateFormLead(input: {
  data: unknown;
  context: CanonicalCommandContext;
  intakeLeadId?: mongoose.Types.ObjectId;
  /** Takes over the post-commit work (Granot, text, sheets) so the caller can answer once the lead is saved. */
  runInBackground?: (finish: () => Promise<FormLeadIngestionResult>) => void;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: FormLeadIngestionResult;
}> {
  const data = { ...createFormLeadSchema.parse(input.data), ingestion_source: undefined };
  const changeIds = preallocatedChangeIds(1);
  let finalized: FormLeadIngestionResult;
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "createFormLead",
    context: input.context,
    operation: async (tx) => {
      const pending = await beginFormLeadIngestion(data, {
        ...tx,
        intakeLeadId: input.intakeLeadId,
        ingestion_origin: deriveFormLeadIngestionOrigin({
          commandOrigin: input.context.provenance.origin,
          actorType: input.context.actor.actor_type,
        }),
      });
      if (!pending.reusedExistingLead) {
        await persistPlannedMutations(
          "createFormLead",
          input.context,
          tx,
          [
            {
              entity: { model: "FormLead", id: pending.lead._id.toString() },
              revision_before: 0,
              fields: createFields(pending.lead, [...FORM_LEAD_CHANGE_PATHS, "external_sheet_review"]),
            },
          ],
          changeIds,
        );
      }
      return {
        entity_refs: [{ model: "FormLead", id: pending.lead._id.toString() }],
        pending,
      };
    },
    finalize: async (pending) => {
      const finish = async () => {
        try {
          return await completeFormLeadIngestion(pending);
        } finally {
          // Post-commit, bounded and non-throwing: mint the Contact Number promptly. A reused
          // (duplicate) submission committed no change, so it wakes nothing.
          if (!pending.reusedExistingLead) {
            // Bounded and never throws: the Lead's `lead_link` job mints its number and links it.
            await wakeLeadLinksAfterLeadCommand({ target: { model: "FormLead", id: pending.lead._id.toString() }, change_ids: changeIds.map(String) });
          }
        }
      };
      if (input.runInBackground && !pending.reusedExistingLead) {
        finalized = acceptedFormLeadIngestion(pending);
        input.runInBackground(finish);
      } else {
        finalized = await finish();
      }
    },
  });
  if (command.status === "already_applied") {
    const ref = command.entity_refs.find((entry) => entry.model === "FormLead");
    const lead = ref && await getFormLeadModel().findById(ref.id);
    if (!lead) throw new NotFoundError("Previously created Form Lead is no longer available");
    const crm = await granotDeliveryStatus(lead._id, lead.post_to_granot ? "unknown" : "skipped");
    finalized = {
      lead, sheet_sync_status: "skipped", messaging_status: "skipped", lead_message_id: null,
      crm_sync_status: crm.status, crm_response: crm.response,
      crm_company_label: lead.crm_source_label_snapshot ?? "",
    };
  }
  return { command, data: finalized! };
}

export async function runExistingCreateCallLead(input: {
  data: unknown;
  context: CanonicalCommandContext;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: Awaited<ReturnType<typeof completeCallLeadIngestion>>;
}> {
  throw new V1ServiceError("Only a qualified RingCentral inbound queue call can create a Call Lead", 409);
}

export async function runExistingUpdateSourceOwnedLead(input: {
  lead_model: "FormLead" | "CallLead";
  lead_id: string;
  patch: Record<string, unknown>;
  context: CanonicalCommandContext;
  expected?: Record<string, unknown>;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: unknown;
}> {
  const update =
    input.lead_model === "FormLead"
      ? updateFormLeadSchema.parse(input.patch)
      : updateCallLeadSchema.parse(input.patch);
  const changeIds = preallocatedChangeIds(1);
  let updated: unknown;
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "updateSourceOwnedLead",
    context: input.context,
    operation: async (tx) => {
      const before = await loadLeadSnapshot(input.lead_model, input.lead_id, tx.session);
      if (input.lead_model === "FormLead") {
        updated = await correctFormLead(
          input.lead_id,
          updateFormLeadSchema.parse(update),
          {
            transaction: tx,
            ...(input.expected ? { expected: input.expected } : {}),
          },
        );
      } else {
        updated = await correctCallLead(
          input.lead_id,
          updateCallLeadSchema.parse(update),
          { transaction: tx },
        );
      }
      const after = (updated as { toObject: () => Record<string, unknown> }).toObject();
      const fields = collectDocumentFieldChanges(
        before,
        after,
        input.lead_model === "FormLead" ? FORM_LEAD_CHANGE_PATHS : CALL_LEAD_CHANGE_PATHS,
      );
      if (fields.length > 0) {
        await persistPlannedMutations(
          "updateSourceOwnedLead",
          input.context,
          tx,
          [
            {
              entity: { model: input.lead_model, id: input.lead_id },
              revision_before: Number(before?.domain_revision ?? 0),
              fields,
            },
          ],
          changeIds,
        );
      }
      return {
        entity_refs: [{ model: input.lead_model, id: input.lead_id }],
        pending:
          fields.length > 0
            ? {
                resource: "source_lead" as const,
                operation:
                  input.lead_model === "FormLead"
                    ? "form_lead.update"
                    : "call_lead.update",
                leadModel: input.lead_model,
                leadId: input.lead_id,
              }
            : undefined,
      };
    },
    // Runs only when a change committed (pending is set only for fields.length > 0, and a replay
    // skips finalize). The Form Lead wake nominates only phone/contact/official-flag changes.
    finalize: async (pending) => {
      try {
        await finalizeSheetSync(pending);
      } finally {
        // The lead link refreshes for either Lead model (its snapshot shows name, Job Number, rep and state).
        await wakeLeadLinksAfterLeadCommand({ target: { model: input.lead_model, id: input.lead_id }, change_ids: changeIds.map(String) });
      }
    },
  });
  return { command, data: updated };
}

export async function runExistingCreateBookingFromLead(input: {
  data: unknown;
  context: CanonicalCommandContext;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: unknown;
}> {
  const data = createBookedLeadSchema.parse(input.data);
  const changeIds = preallocatedChangeIds(2);
  let finalized: unknown;
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "createBookingFromLead",
    context: input.context,
    operation: async (tx) => {
      const pending = await createBookedLeadInTransaction(data, tx);
      if (pending.outcome.kind !== "duplicate") {
        const booking = await BookedLead.findById(pending.outcome.bookingId).session(
          tx.session ?? null,
        );
        const lead = await getLinkedLead(data.lead_model, data.lead_ref, tx.session);
        const mutations: Array<Omit<AggregateMutationPlan, "change_id">> = [
          {
            entity: {
              model: "BookedLead",
              id: String(pending.outcome.bookingId),
            },
            revision_before: Number(
              (booking as { domain_revision?: number } | null)?.domain_revision ?? 0,
            ),
            fields: [
              { path: "job_no", after: data.job_no },
              { path: "lead_ref", after: data.lead_ref },
              { path: "lead_model", after: data.lead_model },
            ],
          },
          {
            entity: { model: data.lead_model, id: data.lead_ref },
            revision_before: Number(
              (lead as { domain_revision?: number }).domain_revision ?? 0,
            ),
            fields: [{ path: "booked", after: String(pending.outcome.bookingId) }],
          },
        ];
        await persistPlannedMutations(
          "createBookingFromLead",
          input.context,
          tx,
          mutations,
          changeIds,
        );
      }
      return {
        entity_refs: [
          { model: "BookedLead", id: String(pending.outcome.bookingId) },
          { model: data.lead_model, id: data.lead_ref },
        ],
        warnings: pending.warnings,
        pending,
      };
    },
    finalize: async (pending) => {
      finalized = await finalizeBookedLeadCreateAfterCommit(
        data,
        pending.merchant,
        pending.warnings,
        pending.outcome,
      );
    },
  });
  return { command, data: finalized };
}

export async function runExistingCreateLeadlessBooking(input: {
  data: unknown;
  context: CanonicalCommandContext;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: unknown;
}> {
  const data = createLeadlessBookingSchema.parse(input.data);
  const changeIds = preallocatedChangeIds(1);
  let bookingId: string | undefined;
  let reconciliationCaseId: string | undefined;
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "createLeadlessBooking",
    context: input.context,
    operation: async (tx) => {
      const pending = await createLeadlessBookingInTransaction(
        { ...data, ingestion_source: undefined },
        tx,
      );
      bookingId = pending.booking._id.toString();
      reconciliationCaseId = pending.reconciliation_case_id;
      await persistPlannedMutations(
        "createLeadlessBooking",
        input.context,
        tx,
        [
          {
            entity: { model: "BookedLead", id: bookingId },
            revision_before: 0,
            fields: createFields(pending.booking, BOOKED_LEAD_CHANGE_PATHS),
          },
        ],
        changeIds,
      );
      return {
        entity_refs: [{ model: "BookedLead", id: bookingId }],
        warnings: pending.warnings,
        pending,
      };
    },
    finalize: async (pending) => {
      await finalizeSheetSync(pending.sheetJob);
      await recordBookingDailyOperationsFact({
        bookingId: pending.booking._id.toString(),
        bookingKind: "leadless",
        customer_name: pending.booking.customer_name ?? null,
        job_no: pending.booking.job_no ?? null,
        source_company: pending.booking.source ?? null,
      });
    },
  });
  return {
    command,
    data: bookingId
      ? await (async () => {
          const booking = await populateBookedLead(
            toObjectId(bookingId),
          );
          return {
            booking,
            message: "Leadless booking created.",
            warnings: command.warnings,
            total_binder_amount: booking.total_binder_amount,
            ...(booking.booking_origin === "owner_booking" && reconciliationCaseId
              ? { reconciliation_case_id: reconciliationCaseId }
              : {}),
          };
        })()
      : null,
  };
}

/**
 * Owner bookings backfill (B3): one historical Owner workbook sale → one official Booking.
 * Owner/Admin only. No reconciliation case and no Today fact: these are past sales.
 */
export async function runOwnerBackfillBooking(input: {
  data: unknown;
  context: CanonicalCommandContext;
}): Promise<{ command: CompatibilityCanonicalCommandResult; booking_id: string | null }> {
  const actorType = input.context.actor.actor_type;
  if (actorType !== "owner" && actorType !== "admin") {
    throw new V1ServiceError("The Owner backfill needs an Owner or Admin actor", 403);
  }
  const data = ownerBackfillBookingSchema.parse(input.data);
  const changeIds = preallocatedChangeIds(1);
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "backfillOwnerBooking",
    context: input.context,
    operation: async (tx) => {
      const pending = await createOwnerBackfillBookingInTransaction(data, tx);
      const bookingId = pending.booking._id.toString();
      await persistPlannedMutations(
        "backfillOwnerBooking",
        input.context,
        tx,
        [{ entity: { model: "BookedLead", id: bookingId }, revision_before: 0, fields: createFields(pending.booking, BOOKED_LEAD_CHANGE_PATHS) }],
        changeIds,
      );
      return { entity_refs: [{ model: "BookedLead", id: bookingId }], warnings: pending.warnings, pending };
    },
    finalize: async (pending) => {
      await finalizeSheetSync(pending.sheetJob);
    },
  });
  return { command, booking_id: command.entity_refs.find((r) => r.model === "BookedLead")?.id ?? null };
}

export async function runExistingCreateReferralBooking(input: {
  data: unknown;
  context: CanonicalCommandContext;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: unknown;
}> {
  const data = createReferralBookingSchema.parse(input.data);
  const changeIds = preallocatedChangeIds(1);
  let finalized: unknown;
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "createExistingReferralBooking",
    context: input.context,
    operation: async (tx) => {
      const pending = await createReferralBookingInTransaction(data, tx);
      await persistPlannedMutations(
        "createExistingReferralBooking",
        input.context,
        tx,
        [
          {
            entity: { model: "BookedLead", id: pending.booking._id.toString() },
            revision_before: 0,
            fields: createFields(pending.booking, BOOKED_LEAD_CHANGE_PATHS),
          },
        ],
        changeIds,
      );
      return {
        entity_refs: [
          { model: "BookedLead", id: pending.booking._id.toString() },
        ],
        warnings: pending.warnings,
        pending,
      };
    },
    finalize: async (pending) => {
      finalized = await pending.finalize();
      await recordBookingDailyOperationsFact({
        bookingId: pending.booking._id.toString(),
        bookingKind: "referral",
        customer_name: pending.booking.customer_name ?? null,
        job_no: pending.booking.job_no ?? null,
        source_company: pending.booking.source ?? null,
      });
    },
  });
  return { command, data: finalized };
}

export async function runExistingCreateCancellation(input: {
  data: unknown;
  context: CanonicalCommandContext;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: unknown;
}> {
  const data = createCancelledLeadSchema.parse(input.data);
  const changeIds = preallocatedChangeIds(3);
  let cancellation: unknown;
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "createCancellation",
    context: input.context,
    operation: async (tx) => {
      const pending = await createCancelledLeadInTransaction(
        { ...data, ingestion_source: undefined },
        {},
        tx,
      );
      cancellation = pending.cancellation;
      const mutations: Array<Omit<AggregateMutationPlan, "change_id">> = [
        {
          entity: {
            model: "CancelledLead",
            id: pending.cancellation._id.toString(),
          },
          revision_before: 0,
          fields: createFields(pending.cancellation, CANCELLED_LEAD_CHANGE_PATHS),
        },
        {
          entity: { model: "BookedLead", id: pending.booking._id.toString() },
          revision_before: Number(pending.booking.domain_revision ?? 0),
          fields: [
            { path: "cancelled", after: pending.cancellation._id.toString() },
          ],
        },
      ];
      if (pending.booking.lead_model && pending.booking.lead_ref) {
        const lead = await getLinkedLead(
          pending.booking.lead_model as "FormLead" | "CallLead",
          pending.booking.lead_ref.toString(),
          tx.session,
        );
        mutations.push({
          entity: {
            model: pending.booking.lead_model as "FormLead" | "CallLead",
            id: pending.booking.lead_ref.toString(),
          },
          revision_before: Number(
            (lead as { domain_revision?: number }).domain_revision ?? 0,
          ),
          fields: [
            { path: "cancelled", after: pending.cancellation._id.toString() },
          ],
        });
      }
      await persistPlannedMutations(
        "createCancellation",
        input.context,
        tx,
        mutations,
        changeIds,
      );
      return {
        entity_refs: [
          { model: "CancelledLead", id: pending.cancellation._id.toString() },
          { model: "BookedLead", id: pending.booking._id.toString() },
        ],
        pending,
      };
    },
    finalize: async (pending) => {
      await finalizeSheetSync(pending.job);
      const cancellationDoc = pending.cancellation as {
        _id: { toString(): string };
        customer_name?: string | null;
        job_no?: string | null;
        lead_ref?: { toString(): string } | null;
        lead_model?: "FormLead" | "CallLead" | null;
      };
      await recordCancellationDailyOperationsFact({
        cancellationId: cancellationDoc._id.toString(),
        bookingId: pending.booking._id.toString(),
        customer_name: cancellationDoc.customer_name ?? pending.booking.customer_name ?? null,
        job_no: cancellationDoc.job_no ?? pending.booking.job_no ?? null,
        source_company: pending.booking.source ?? null,
        lead_id: cancellationDoc.lead_ref?.toString() ?? pending.booking.lead_ref?.toString() ?? null,
        lead_model:
          cancellationDoc.lead_model ??
          (pending.booking.lead_model as "FormLead" | "CallLead" | null) ??
          null,
      });
    },
  });
  return { command, data: cancellation };
}

export async function runExistingUpdateBookedLead(input: {
  booking_id: string;
  patch: Record<string, unknown>;
  context: CanonicalCommandContext;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: unknown;
}> {
  const patch = updateBookedLeadSchema.parse(input.patch);
  const changeIds = preallocatedChangeIds(2);
  let finalized: unknown;
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "updateBookedLead",
    context: input.context,
    operation: async (tx) => {
      const pending = await updateBookedLeadInTransaction(
        input.booking_id,
        patch,
        tx,
      );
      finalized = pending.result;
      if (!pending.noop) {
        await persistPlannedMutations(
          "updateBookedLead",
          input.context,
          tx,
          pending.mutations,
          changeIds,
        );
      }
      return {
        entity_refs: [{ model: "BookedLead", id: input.booking_id }],
        warnings: pending.warnings,
        pending: pending.noop ? undefined : pending.job,
      };
    },
    finalize: finalizeSheetSync,
  });
  return { command, data: finalized };
}

export async function runExistingUpdateCancelledLead(input: {
  cancellation_id: string;
  patch: Record<string, unknown>;
  context: CanonicalCommandContext;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: unknown;
}> {
  const patch = updateCancelledLeadSchema.parse(input.patch);
  const changeIds = preallocatedChangeIds(1);
  let updated: unknown;
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "updateCancelledLead",
    context: input.context,
    operation: async (tx) => {
      const pending = await updateCancelledLeadInTransaction(
        input.cancellation_id,
        patch,
        tx,
      );
      updated = pending.cancellation;
      if (!pending.noop) {
        await persistPlannedMutations(
          "updateCancelledLead",
          input.context,
          tx,
          pending.mutations,
          changeIds,
        );
      }
      return {
        entity_refs: [{ model: "CancelledLead", id: input.cancellation_id }],
        pending: pending.noop ? undefined : pending.job,
      };
    },
    finalize: finalizeSheetSync,
  });
  return { command, data: updated };
}

export async function runExistingCreateBookedLeadFromSource(input: {
  data: unknown;
  context: CanonicalCommandContext;
}): Promise<{
  command: CompatibilityCanonicalCommandResult;
  data: unknown;
}> {
  const changeIds = preallocatedChangeIds(3);
  let finalized: unknown;
  const command = await executeCanonicalCommandWithPostCommit({
    command_name: "createBookingFromLead",
    context: input.context,
    operation: async (tx) => {
      const pending = await createBookedLeadFromSourceInTransaction(
        input.data,
        tx,
      );
      finalized = pending.result;
      if (pending.mutations.length > 0) {
        await persistPlannedMutations(
          "createBookingFromLead",
          input.context,
          tx,
          pending.mutations,
          changeIds,
        );
      }
      return {
        entity_refs: pending.entity_refs,
        warnings: pending.warnings,
        pending,
      };
    },
    finalize: async (pending) => {
      finalized = await pending.finalize();
    },
  });
  if (command.status === "already_applied" && finalized === undefined) {
    finalized = await replayedFromSourceBooking(command);
    const booking = (finalized as { booking?: Parameters<typeof replayedLeadResult>[0] } | undefined)?.booking;
    if (booking && (input.data as { lead_type?: unknown }).lead_type === "Auto") {
      finalized = { ...(finalized as object), lead_result: await replayedLeadResult(booking) };
    }
  }
  return { command, data: finalized };
}

/**
 * A retry with the same `submission_id` after a lost response replays the stored command without
 * running it, so there is no fresh result. Answer with the booking it created, in the same shape as
 * the first response, so the caller shows that booking instead of an empty success.
 */
export async function replayedFromSourceBooking(
  command: Pick<CompatibilityCanonicalCommandResult, "entity_refs" | "warnings">,
  deps: {
    populate?: (id: mongoose.Types.ObjectId) => Promise<{ _id: unknown; total_binder_amount?: unknown }>;
    findCaseId?: (bookingId: mongoose.Types.ObjectId) => Promise<string | null>;
  } = {},
) {
  const ref = command.entity_refs.find((entry) => entry.model === "BookedLead");
  if (!ref) return undefined;
  const populate = deps.populate ?? populateBookedLead;
  const findCaseId =
    deps.findCaseId ??
    (async (bookingId: mongoose.Types.ObjectId) => {
      const found = await BookingLeadReconciliationCase.findOne({ booking: bookingId })
        .select("_id")
        .lean()
        .exec();
      return found ? String(found._id) : null;
    });
  const bookingId = toObjectId(ref.id);
  const booking = await populate(bookingId).catch((error: unknown) => {
    if (error instanceof mongoose.Error.DocumentNotFoundError) {
      throw new V1ServiceError("The booking filed by this submission no longer exists", 409);
    }
    throw error;
  });
  const reconciliationCaseId = await findCaseId(bookingId);
  return {
    booking,
    message: "Booking already filed; existing booking returned.",
    warnings: [...command.warnings],
    total_binder_amount: booking.total_binder_amount,
    replayed: true,
    ...(reconciliationCaseId ? { reconciliation_case_id: reconciliationCaseId } : {}),
  };
}

export async function runExistingDeleteFormLead(input: {
  lead_id: string;
  cascade: boolean;
  context: CanonicalCommandContext;
}): Promise<CompatibilityCanonicalCommandResult> {
  const changeIds = preallocatedChangeIds(4);
  return executeCanonicalCommandWithPostCommit({
    command_name: "deleteFormLead",
    context: input.context,
    operation: async (tx) => {
      const pending = await beginFormLeadRemoval(
        input.lead_id,
        input.cascade,
        tx,
      );
      await persistPlannedMutations(
        "deleteFormLead",
        input.context,
        tx,
        pending.mutations,
        changeIds,
      );
      return {
        entity_refs: pending.entity_refs,
        pending,
      };
    },
    finalize: finalizeDelete,
  });
}

export async function runExistingDeleteCallLead(input: {
  lead_id: string;
  cascade: boolean;
  context: CanonicalCommandContext;
}): Promise<CompatibilityCanonicalCommandResult> {
  const changeIds = preallocatedChangeIds(4);
  return executeCanonicalCommandWithPostCommit({
    command_name: "deleteCallLead",
    context: input.context,
    operation: async (tx) => {
      const pending = await beginCallLeadRemoval(
        input.lead_id,
        input.cascade,
        tx,
      );
      await persistPlannedMutations(
        "deleteCallLead",
        input.context,
        tx,
        pending.mutations,
        changeIds,
      );
      return {
        entity_refs: pending.entity_refs,
        pending,
      };
    },
    finalize: finalizeDelete,
  });
}

export async function runExistingDeleteBookedLead(input: {
  booking_id: string;
  cascade: boolean;
  context: CanonicalCommandContext;
}): Promise<CompatibilityCanonicalCommandResult> {
  const changeIds = preallocatedChangeIds(5);
  return executeCanonicalCommandWithPostCommit({
    command_name: "deleteBookedLead",
    context: input.context,
    operation: async (tx) => {
      const pending = await deleteBookedLeadInTransaction(
        input.booking_id,
        input.cascade,
        tx,
      );
      await persistPlannedMutations(
        "deleteBookedLead",
        input.context,
        tx,
        pending.mutations,
        changeIds,
      );
      return {
        entity_refs: pending.entity_refs,
        pending,
      };
    },
    finalize: finalizeDelete,
  });
}

export async function runExistingDeleteCancelledLead(input: {
  cancellation_id: string;
  context: CanonicalCommandContext;
}): Promise<CompatibilityCanonicalCommandResult> {
  const changeIds = preallocatedChangeIds(3);
  return executeCanonicalCommandWithPostCommit({
    command_name: "deleteCancelledLead",
    context: input.context,
    operation: async (tx) => {
      const pending = await deleteCancelledLeadInTransaction(
        input.cancellation_id,
        tx,
      );
      await persistPlannedMutations(
        "deleteCancelledLead",
        input.context,
        tx,
        pending.mutations,
        changeIds,
      );
      return {
        entity_refs: pending.entity_refs,
        pending,
      };
    },
    finalize: finalizeDelete,
  });
}

async function finalizeDelete(pending: {
  finalize: () => Promise<void>;
}): Promise<void> {
  await pending.finalize();
}

async function loadLeadSnapshot(
  model: "FormLead" | "CallLead",
  id: string,
  session?: mongoose.ClientSession,
): Promise<Record<string, unknown> | null> {
  const lead = await getLinkedLead(model, id, session);
  return (lead as { toObject: () => Record<string, unknown> }).toObject();
}
