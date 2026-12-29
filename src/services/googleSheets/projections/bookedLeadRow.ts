import {
  CRM_SOURCE_LABELS,
  getCallLeadSourceCompanyLabel,
  getFormLeadSourceCompanyLabel,
  getSourceCompanyLabel,
  resolveSourceCompany,
  type LocalType,
} from "../../../config/domain";
import type { BookedLeadSheetSource } from "../types";
import {
  cancelledCell,
  formatDateOnly,
  formatNumber,
  formatTimestamp,
  optionalLocalCell,
  splitCell,
} from "./cells";

export function bookedLeadToRow(booking: BookedLeadSheetSource): string[] {
  const allocations = booking.agent_allocations ?? [];
  const customerName = booking.customer?.full_name ?? booking.customer_name ?? "";
  return [
    formatTimestamp(booking.timestamp),
    allocations[0]?.agent_name_snapshot ?? "",
    allocations[1]?.agent_name_snapshot ?? "",
    formatNumber(booking.total_binder_amount),
    splitCell(allocations),
    formatDateOnly(booking.book_date),
    booking.job_no ?? "",
    customerName,
    formatNumber(booking.deposit_amount),
    booking.merchant,
    bookedLeadSourceCell(booking),
    booking._id.toString(),
    typeof booking.lead_ref === "string" ? booking.lead_ref : booking.lead_ref?.toString() ?? "",
    optionalLocalCell(booking.local),
    cancelledCell(Boolean(booking.cancelled)),
  ];
}

const REFERRAL_LABEL = "Referral";

/**
 * Master Booked's Source cell: always a granularity label ("10best Inbounds") or "Referral",
 * never a company slug such as `tbm_leads` (Owner decision 2026-12-20).
 */
export function bookedLeadSourceCell(booking: BookedLeadSheetSource): string {
  const resolved = booking.source_granularity?.label?.trim();
  if (resolved) return resolved;
  if (booking.is_referral_booking || booking.source.trim().toLowerCase() === "referral") {
    return REFERRAL_LABEL;
  }
  const entered = booking.employee_source_snapshot?.crm_source_label_snapshot?.trim();
  if (entered) return entered;
  if ((CRM_SOURCE_LABELS as readonly string[]).includes(booking.source)) return booking.source;

  const sourceCompany = resolveSourceCompany(booking.source);
  if (!sourceCompany) return booking.source;
  if (sourceCompany === "not_provided") return getSourceCompanyLabel(sourceCompany);
  if (booking.lead_model === "FormLead") {
    return getFormLeadSourceCompanyLabel(sourceCompany, booking.local as LocalType | undefined);
  }
  if (booking.lead_model === "CallLead") return getCallLeadSourceCompanyLabel(sourceCompany);
  // No lead and no resolved granularity: a company with one label prints it; otherwise the
  // company's own name (the source-granularity stamp script reports these so none remain).
  const formLabel = getFormLeadSourceCompanyLabel(sourceCompany);
  return formLabel === getCallLeadSourceCompanyLabel(sourceCompany)
    ? formLabel
    : getSourceCompanyLabel(sourceCompany);
}
