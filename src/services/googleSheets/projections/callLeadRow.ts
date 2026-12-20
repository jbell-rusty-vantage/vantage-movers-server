import { getCallLeadSourceCompanyLabel } from "../../../config/domain";
import type { CallLeadSheetSource } from "../types";
import {
  booleanCell,
  bookedCell,
  bookedDateCell,
  cancelledCell,
  formatNumber,
  formatTimestamp,
  optionalLocalCell,
  overThresholdCell,
  textCell,
} from "./cells";

export function callLeadToRow(lead: CallLeadSheetSource): string[] {
  // A Form–Call sibling Call booked through its original Form shows the same Booked cells as the Form
  // (Owner 2026-12-19). It never holds `booked`, so lead counts and Outreach see one booked Lead.
  const viaForm = !lead.booked && lead.booked_via && typeof lead.booked_via !== "string" ? lead.booked_via : null;
  return [
    formatTimestamp(lead.timestamp),
    lead.job_no ?? "",
    textCell(lead.phone_number),
    formatNumber(lead.duration),
    bookedCell(Boolean(lead.booked) || Boolean(viaForm)),
    bookedDateCell(lead.booked ?? viaForm),
    overThresholdCell(Boolean(lead.over_2000) || Boolean(viaForm?.over_2000), ">2k"),
    overThresholdCell(Boolean(lead.over_4000) || Boolean(viaForm?.over_4000), ">4k"),
    cancelledCell(Boolean(lead.cancelled) || Boolean(viaForm?.cancelled)),
    optionalLocalCell(lead.local),
    formatNumber(lead.cubic_feet),
    lead._id.toString(),
    lead.crm_source_label_snapshot?.trim() ||
      lead.source_granularity_label_snapshot?.trim() ||
      getCallLeadSourceCompanyLabel(lead.source_company),
    booleanCell(Boolean(lead.form_fill)),
    lead.receiver_agent_name_snapshot?.trim() ?? "",
  ];
}
