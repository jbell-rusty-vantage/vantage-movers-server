import type { ClientSession } from "mongoose";
import { getLeadSourceCompanyModel } from "../../models/LeadSourceCompany";
import { getLeadSourceGranularityModel } from "../../models/LeadSourceGranularity";
import type { SourceAssignmentSnapshot } from "../employeeBookings/types";
import { V1ServiceError } from "../v1ServiceError";

/** What a booking stores when nobody named its source. It never means Main Site. */
export const BOOKING_SOURCE_NOT_PROVIDED = "not_provided";

/** The source as typed, or undefined when it is blank or says "not provided". */
export function statedBookingSource(value?: string | null): string | undefined {
  const text = value?.trim();
  return text && !/^not[ _]provided$/i.test(text) ? text : undefined;
}

export function notProvidedSourceAssignment(channel: "form" | "call"): SourceAssignmentSnapshot {
  return { source_company: BOOKING_SOURCE_NOT_PROVIDED, channel };
}

/** One of our source labels (`crm_label`, for example "10best Inbounds"). It must belong to exactly one source. */
export async function resolveBookingSourceLabel(label: string, session?: ClientSession) {
  const matches = await getLeadSourceGranularityModel().find({ crm_label: label }).limit(2).session(session ?? null).lean().exec();
  if (matches.length !== 1) throw new V1ServiceError(matches.length ? `More than one source is called ${label}` : `Unknown source: ${label}`, 422);
  const granularity = matches[0]!;
  const company = await getLeadSourceCompanyModel().findById(granularity.source_company).session(session ?? null).lean().exec();
  if (!company) throw new V1ServiceError("Source company not found for granularity", 422);
  return { company, granularity };
}

/** `BookedLead.source_granularity`, the one spelling Master Booked prints. */
export function bookingSourceGranularity<Basis extends "owner_override" | "booking_input">(
  source: Awaited<ReturnType<typeof resolveBookingSourceLabel>>,
  basis: Basis,
  resolvedAt: Date,
) {
  return {
    granularity_id: source.granularity._id,
    granularity_key: source.granularity.granularity_key,
    label: source.granularity.crm_label,
    lead_source_company: source.company._id,
    basis,
    resolved_at: resolvedAt,
  };
}

type LeadSourceLabels = {
  crm_source_label_snapshot?: unknown;
  source_granularity_label_snapshot?: unknown;
  source_company_label_snapshot?: unknown;
  source_company?: unknown;
};

/** How a lead's own source is written on a booking. Undefined when the lead has none. */
export function leadSourceLabel(lead: LeadSourceLabels): string | undefined {
  const label = [
    lead.crm_source_label_snapshot,
    lead.source_granularity_label_snapshot,
    lead.source_company_label_snapshot,
    lead.source_company,
  ].find((value): value is string => typeof value === "string" && Boolean(value.trim()));
  return statedBookingSource(label);
}
