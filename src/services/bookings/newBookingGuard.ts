import type { ClientSession } from "mongoose";
import { BOOKED_LEAD_JOB_DIGITS_INDEX, BOOKED_LEAD_NORMALIZED_JOB_INDEX, BookedLead } from "../../models/BookedLead";
import { AppError } from "../errors/AppError";
import { ERROR_CODES } from "../errors/errorCodes";
import { bookingJobDigits, normalizeJobNo } from "./bookingIdentity";

/**
 * Commit-time rechecks for a *new* booking from a lead (`POST /api/v1/booked-leads/from-source` with
 * `require_unbooked_lead: true`, sent by Admin's Book lead flow).
 *
 * Without the flag the route keeps its historical behaviour: a Form Lead that already has a booking
 * has that booking overwritten ("upserted"). With the flag the command refuses instead, inside the
 * same transaction that would write, so a concurrent create sees the first one's `lead.booked`.
 */
export type NewBookingRefusal = "lead_already_booked" | "lead_cancelled" | "duplicate_lead" | "job_number_taken";

const MESSAGES: Record<NewBookingRefusal, string> = {
  lead_already_booked: "This lead already has a booking",
  lead_cancelled: "This lead's booking was cancelled",
  duplicate_lead: "This lead is a duplicate; book the original lead",
  job_number_taken: "Another booking already uses this job number",
};

export class NewBookingRefusedError extends AppError {
  readonly reason: NewBookingRefusal;
  readonly existingBookingId: string | null;
  constructor(reason: NewBookingRefusal, existingBookingId: string | null) {
    super(MESSAGES[reason], {
      code: ERROR_CODES.CONFLICT,
      statusCode: 409,
      metadata: { reason, existing_booking_id: existingBookingId },
    });
    this.reason = reason;
    this.existingBookingId = existingBookingId;
  }

  /** Ids only, no customer data. */
  toHttpBody() {
    return {
      ok: false as const,
      code: this.code,
      error: this.message,
      reason: this.reason,
      existing_booking_id: this.existingBookingId,
    };
  }
}

export function isNewBookingRefusedError(error: unknown): error is NewBookingRefusedError {
  return error instanceof NewBookingRefusedError;
}

type BookableLead = {
  _id: { toString(): string };
  booked?: unknown;
  cancelled?: unknown;
  get?: (path: string) => unknown;
  duplicate?: unknown;
};

function idText(value: unknown): string | null {
  if (!value) return null;
  const text = String((value as { _id?: unknown })._id ?? value);
  return text && text !== "[object Object]" ? text : null;
}

/**
 * Refuses a new booking for a lead that is already booked, cancelled or a duplicate, or whose job
 * number another booking holds. A lead booked by this same `submission_id` passes, so the existing
 * duplicate-submission path still returns that booking.
 */
export async function assertLeadBookableForNewBooking(input: {
  lead: BookableLead;
  jobNo?: string | null;
  submissionId?: string | null;
  session?: ClientSession;
}): Promise<void> {
  const { lead, session } = input;
  // A cancelled lead keeps `booked` (the cancellation mirror leaves it), so cancelled is checked first.
  if (idText(lead.cancelled)) throw new NewBookingRefusedError("lead_cancelled", idText(lead.booked));
  const bookedId = idText(lead.booked);
  if (bookedId) {
    const submissionId = input.submissionId?.trim();
    const sameSubmission = submissionId
      ? await BookedLead.exists({ _id: bookedId, submission_id: submissionId }).session(session ?? null)
      : null;
    if (!sameSubmission) throw new NewBookingRefusedError("lead_already_booked", bookedId);
    return;
  }
  const duplicate = typeof lead.get === "function" ? lead.get("duplicate") : lead.duplicate;
  if (duplicate === true) throw new NewBookingRefusedError("duplicate_lead", null);

  const normalized = normalizeJobNo(input.jobNo ?? null);
  if (normalized) {
    const digits = bookingJobDigits(input.jobNo ?? null);
    const holder = await BookedLead.findOne(digits ? { $or: [{ normalized_job_no: normalized }, { job_digits: digits }] } : { normalized_job_no: normalized })
      .session(session ?? null)
      .select("_id")
      .lean()
      .exec();
    if (holder) throw new NewBookingRefusedError("job_number_taken", String(holder._id));
  }
}

/**
 * A booking write that hit BookedLead's unique `normalized_job_no` or `job_digits` index (any create path). Other collections'
 * compound indexes that include `normalized_job_no` (Granot links and cases) do not match.
 */
export function isBookingJobNumberDuplicateKey(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; keyPattern?: unknown; message?: unknown };
  if (record.code !== 11000) return false;
  if (record.keyPattern && typeof record.keyPattern === "object") {
    const keys = Object.keys(record.keyPattern as Record<string, unknown>);
    if (keys.length !== 1 || (keys[0] !== "normalized_job_no" && keys[0] !== "job_digits")) return false;
  }
  const message = typeof record.message === "string" ? record.message : "";
  // The collection (from the model, `booked_leads`) is checked too: CallLead has an index with the same default name.
  const collection = BookedLead.collection.collectionName;
  return [...BOOKED_LEAD_NORMALIZED_JOB_INDEX.accepted_names, BOOKED_LEAD_JOB_DIGITS_INDEX.name]
    .some((name) => message.includes(`.${collection} index: ${name} `));
}
