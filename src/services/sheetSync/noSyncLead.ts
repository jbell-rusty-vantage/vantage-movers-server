import { getCallLeadReportingDecision } from "../leads/callLeadReportingDisposition";
import { hasFormBadProjection } from "../googleSheets/leadReportingTargets";
import { normalizePhoneNumberToE164Like } from "../ringcentral/phone-normalization";
/**
 * Shared No-Sync Lead predicates for Sheet Sync planner, legacy sync, and
 * Owner contains. Only `no_sync === true` excludes. Missing / false / null
 * stay syncable.
 */

/**
 * Inbound lines whose Call Leads are stored in Mongo but never written to a lead sheet
 * (Owner, 2026-12-28): (888) 477-9232, the Main Site line. Covers Calls, Duplicate Calls and
 * Bad Call Leads. Bookings and cancellations still reach Master Booked, and rows written
 * before the rule are left as they were: neither updated nor removed.
 */
const LEAD_SHEET_EXCLUDED_NUMBERS: ReadonlySet<string> = new Set(["+18884779232"]);

export function isLeadSheetExcludedCall(lead: { ringcentral?: unknown }): boolean {
  const dialed = (lead.ringcentral as { target_phone_number?: unknown } | null | undefined)?.target_phone_number;
  const normalized = typeof dialed === "string" ? normalizePhoneNumberToE164Like(dialed) : null;
  return normalized != null && LEAD_SHEET_EXCLUDED_NUMBERS.has(normalized);
}

export function isNoSyncLead(lead: { no_sync?: boolean | null }): boolean {
  return lead.no_sync === true;
}

export function noSyncAppliesToNormalTabs(lead: {
  _id?: unknown;
  no_sync?: boolean | null;
  duplicate?: boolean | null;
  bad_lead?: unknown;
  ringcentral?: unknown;
  external_call_admission?: unknown;
  source_company?: unknown;
  lead_source_company?: unknown;
  source_granularity_id?: unknown;
  created_on_unmatched?: boolean | null;
  form_fill?: boolean | null;
  external_sheet_review?: unknown;
  timestamp?: unknown;
}): boolean {
  if (lead.no_sync !== true) return false;
  if (lead.duplicate === true) return false;
  if (hasFormBadProjection(lead)) return false;
  const disposition = getCallLeadReportingDecision(lead).disposition;
  if (disposition === "duplicate_calls" || disposition === "bad_call_leads") return false;
  return true;
}
