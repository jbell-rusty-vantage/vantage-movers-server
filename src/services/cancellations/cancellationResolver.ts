import type mongoose from "mongoose";
import { BookedLead, type BookedLeadDocument } from "../../models/BookedLead";
import type { CreateCancelledLeadInput } from "../../validation/v1.validation";
import { resolveSourceLeadById } from "../leads";
import { AppError } from "../errors/AppError";
import { ERROR_CODES } from "../errors/errorCodes";
import { V1ServiceError } from "../v1ServiceError";

/**
 * 409 for a cancellation create whose booking already has a cancellation.
 *
 * The create route has no durable replay key, so a repeat submit after a lost
 * response lands here. The body names the existing cancellation (an id, no
 * customer data) so a caller can show that record instead of an error. It does
 * not say whether the earlier write came from the same caller.
 */
export class CancellationAlreadyRecordedError extends AppError {
  readonly existingCancellationId: string;
  readonly bookedLeadId: string;
  constructor(bookedLeadId: string, existingCancellationId: string) {
    super("Booked lead is already cancelled", {
      code: ERROR_CODES.CONFLICT,
      statusCode: 409,
      metadata: {
        booked_lead_id: bookedLeadId,
        existing_cancellation_id: existingCancellationId,
      },
    });
    this.bookedLeadId = bookedLeadId;
    this.existingCancellationId = existingCancellationId;
  }

  toHttpBody() {
    return {
      ok: false as const,
      code: this.code,
      error: this.message,
      booked_lead_id: this.bookedLeadId,
      existing_cancellation_id: this.existingCancellationId,
    };
  }
}

export function isCancellationAlreadyRecordedError(
  error: unknown,
): error is CancellationAlreadyRecordedError {
  return error instanceof CancellationAlreadyRecordedError;
}

/**
 * Resolves the booked lead that a cancellation create request targets.
 *
 * Behavior preserved from `v1.service.ts`:
 *   - When the request supplies only `booked_lead`, fetches that booking
 *     directly via `getBookedLeadForCancellation`.
 *   - When neither identifier is supplied, throws 400.
 *   - When `lead_id` is supplied, resolves the source lead, requires that
 *     it has a `booked` reference (otherwise 409), and loads that booking.
 *   - If both `booked_lead` and `lead_id` are supplied and disagree on the
 *     booking id, throws 409 with the `booked_lead does not match the
 *     source lead booking` message.
 *   - When the source lead's `lead_model`/`_id` no longer match the
 *     booking's `lead_model`/`lead_ref`, throws 409 with
 *     `Booked lead does not match the source lead`.
 */
export async function resolveBookedLeadForCancellation(
  input: CreateCancelledLeadInput,
  session?: mongoose.ClientSession,
  options: { allowLeadless?: boolean } = {},
): Promise<mongoose.HydratedDocument<BookedLeadDocument>> {
  if (input.booked_lead && !input.lead_id) {
    return getBookedLeadForCancellation(input.booked_lead, session, options);
  }

  if (!input.lead_id) {
    throw new V1ServiceError("Either booked_lead or lead_id must be provided", 400);
  }

  const { lead, leadModel } = await resolveSourceLeadById(
    input.lead_id,
    session,
  );
  if (!lead.booked) {
    throw new V1ServiceError("Source lead is not booked", 409);
  }

  const booking = await getBookedLeadForCancellation(
    lead.booked.toString(),
    session,
    options,
  );
  if (input.booked_lead && booking._id.toString() !== input.booked_lead) {
    throw new V1ServiceError("booked_lead does not match the source lead booking", 409);
  }
  if (booking.lead_model !== leadModel || booking.lead_ref?.toString() !== lead._id.toString()) {
    throw new V1ServiceError("Booked lead does not match the source lead", 409);
  }

  return booking;
}

/**
 * Loads a booked lead by id with `customer` populated, enforcing the
 * cancellation-side invariants:
 *   - 404 when the booking does not exist.
 *   - 409 when the booking already has a cancellation attached. The error is
 *     a `CancellationAlreadyRecordedError` naming that cancellation.
 *
 * Used by `resolveBookedLeadForCancellation` and exposed so future callers
 * can reuse the exact lookup if they need it.
 */
export async function getBookedLeadForCancellation(
  bookedLeadId: string,
  session?: mongoose.ClientSession,
  options: { allowLeadless?: boolean } = {},
): Promise<mongoose.HydratedDocument<BookedLeadDocument>> {
  const booking = await BookedLead.findById(bookedLeadId)
    .session(session ?? null)
    .populate("customer");
  if (!booking) {
    throw new V1ServiceError("Booked lead not found", 404);
  }
  if (booking.cancelled) {
    throw new CancellationAlreadyRecordedError(
      booking._id.toString(),
      booking.cancelled.toString(),
    );
  }
  // No-lead and Referral bookings cancel on their own (B2, 2026-12-21); a lead-backed booking must
  // still carry its lead. `allowLeadless` is kept for callers but no longer narrows anything.
  void options;
  const standalone = booking.is_referral_booking === true || booking.is_leadless_booking === true;
  if (!standalone && (!booking.lead_ref || !booking.lead_model)) {
    throw new V1ServiceError("Booked lead is missing linked lead metadata", 409);
  }

  return booking;
}
