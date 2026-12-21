/**
 * Owner bookings backfill writer (B3, 2026-12-21): one historical sale from the Owner's
 * "Booked Deal Form (Responses)" workbook becomes an official Booking.
 *
 * Unlike the live booking paths it:
 *   - accepts former (inactive) agents and merchants, without reactivating them;
 *   - keeps the Owner's own timestamp and book date;
 *   - opens no reconciliation case and writes no Today fact (these are past sales);
 *   - stores the source as the Owner's granularity (our one spelling) with basis `owner_sheet`;
 *   - writes `booking_origin: "owner_backfill"` and `provenance` (Owner rows, plan, batch).
 * A no-lead backfill booking can be connected to a lead later through Connect lead.
 * Only the `ops:owner-bookings-backfill` tool calls it, through `runOwnerBackfillBooking`.
 */
import type { ClientSession } from "mongoose";
import { z } from "zod";
import { BookedLead } from "../../models/BookedLead";
import { getLeadSourceCompanyModel } from "../../models/LeadSourceCompany";
import { getLeadSourceGranularityModel } from "../../models/LeadSourceGranularity";
import { toObjectId } from "../../utils/objectId";
import { resolveAgentAllocations } from "../agents";
import { upsertCustomerFromBookingContact } from "../customers/customerFromLead.service";
import { resolveRegistryMerchantByName } from "../operationsRegistry/catalogRegistry";
import { persistSheetSyncIntent, type FullSheetSyncJob } from "../sheetSync";
import { V1ServiceError } from "../v1ServiceError";
import { localSchema, objectIdSchema, requiredFloridaCalendarDate } from "../../validation/v1/common";
import { bookingJobDigits } from "./bookingIdentity";
import { buildBookedLeadWarnings } from "./bookingWarnings";

const money = z.number().finite().min(0);

export const ownerBackfillBookingSchema = z
  .object({
    job_no: z.string().trim().min(1),
    book_date: requiredFloridaCalendarDate,
    /** The Owner row's Timestamp, Florida wall clock, `YYYY-MM-DDTHH:mm:ss`. */
    owner_timestamp: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/),
    customer_name: z.string().trim().min(1),
    agent_allocations: z.array(z.object({ agent_name: z.string().trim().min(1), binder_amount: money }).strict()).min(1),
    deposit_amount: money,
    /** Catalog merchant name (the plan maps the Owner's form label to it). */
    merchant: z.string().trim().min(1),
    referral: z.boolean(),
    /** Our granularity for the Owner's Lead Source; required unless `referral`. */
    source_granularity_id: objectIdSchema.optional(),
    local: localSchema.optional(),
    provenance: z
      .object({
        owner_sheet: z.string().trim().min(1),
        owner_rows: z.array(z.number().int().positive()).min(1),
        plan_checksum: z.string().trim().min(16),
        batch: z.number().int().positive(),
      })
      .strict(),
  })
  .strict()
  .refine((v) => v.referral || Boolean(v.source_granularity_id), "source_granularity_id is required unless referral");

export type OwnerBackfillBookingInput = z.infer<typeof ownerBackfillBookingSchema>;

export function ownerBackfillSheetJob(bookingId: string): FullSheetSyncJob {
  return { resource: "booked_lead", operation: "owner_backfill.create", bookingId };
}

/** Florida wall clock stored as UTC digits, the same convention as `toFloridaTimestamp`. */
export function floridaWallClock(value: string): Date {
  return new Date(`${value}.000Z`);
}

async function resolveSource(input: OwnerBackfillBookingInput, session: ClientSession | undefined, now: Date) {
  if (input.referral) {
    return { source: "referral", source_granularity: { label: "Referral", basis: "referral" as const, resolved_at: now } };
  }
  const granularity = await getLeadSourceGranularityModel()
    .findById(toObjectId(input.source_granularity_id!))
    .session(session ?? null)
    .lean()
    .exec();
  if (!granularity) throw new V1ServiceError("Source granularity not found", 422);
  const company = await getLeadSourceCompanyModel()
    .findById(granularity.source_company)
    .session(session ?? null)
    .lean()
    .exec();
  if (!company) throw new V1ServiceError("Source company not found for granularity", 422);
  return {
    source: company.company_slug as string,
    source_granularity: {
      granularity_id: granularity._id,
      granularity_key: granularity.granularity_key,
      label: granularity.crm_label,
      lead_source_company: company._id,
      basis: "owner_sheet" as const,
      resolved_at: now,
    },
  };
}

export async function createOwnerBackfillBookingInTransaction(
  input: OwnerBackfillBookingInput,
  tx: { session?: ClientSession; now: Date },
) {
  const session = tx.session;
  const jobNo = input.job_no.trim();
  const digits = bookingJobDigits(jobNo);
  if (!digits) throw new V1ServiceError("Job number has no digits", 422);
  const taken = await BookedLead.findOne({ job_digits: digits }).session(session ?? null).select("_id").lean().exec();
  if (taken) throw new V1ServiceError(`A booking already holds job ${digits}`, 409);

  const agent_allocations = await resolveAgentAllocations(input.agent_allocations, { includeInactive: true });
  const merchant = await resolveRegistryMerchantByName(input.merchant, { includeInactive: true });
  if (!merchant) throw new V1ServiceError(`Merchant "${input.merchant}" is not in the catalog`, 422);
  const { source, source_granularity } = await resolveSource(input, session, tx.now);
  const customer = await upsertCustomerFromBookingContact({ customer_name: input.customer_name }, session);
  const total_binder_amount = Math.round(input.agent_allocations.reduce((s, a) => s + a.binder_amount, 0) * 100) / 100;

  const booking = new BookedLead({
    timestamp: floridaWallClock(input.owner_timestamp),
    book_date: input.book_date,
    job_no: jobNo,
    customer_name: input.customer_name,
    ...(customer ? { customer: customer._id } : {}),
    agent_allocations,
    total_binder_amount,
    deposit_amount: input.deposit_amount,
    merchant: merchant.name,
    source,
    source_granularity,
    is_referral_booking: input.referral,
    is_leadless_booking: !input.referral,
    booking_origin: "owner_backfill",
    provenance: { source: "owner_booked_deals", ...input.provenance },
    ...(input.local ? { local: input.local } : {}),
    over_2000: input.deposit_amount > 2000,
    over_4000: input.deposit_amount > 4000,
  });
  await booking.save({ session });
  const sheetJob = ownerBackfillSheetJob(booking._id.toString());
  await persistSheetSyncIntent(sheetJob, session);
  return { booking, sheetJob, warnings: buildBookedLeadWarnings(agent_allocations) };
}
