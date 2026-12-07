/**
 * Sheet tab names, header arrays, and Google Sheets container env-var name
 * constants.
 *
 * This module owns the *names* of env vars (and the type aliases that
 * enumerate them) but never reads `process.env`. Runtime resolution of the
 * mode-aware (`TEST_`-prefixed) env var, and the actual `process.env`
 * lookup, live in `./runtime.ts` so this file stays pure.
 */

export const SHEET_TAB_NAMES = {
  forms: "Forms",
  calls: "Calls",
  duplicates: "Duplicate Forms",
  duplicateCalls: "Duplicate Calls",
  badLeads: "Bad Form Leads",
  badCalls: "Bad Call Leads",
  bookedDeals: "Booked Deals",
  cancelledDeals: "Cancelled Deals",
} as const;

export const SHEET_CONTAINER_ENV_VARS = {
  masterLeads: "MASTER_LEADS_SHEET_ID",
  masterBooked: "MASTER_BOOKED_SHEET_ID",
  sourceLeads: {
    tbm_leads: "TBM_LEADS_SHEET_ID",
    tbm_prime_leads: "TBM_PRIME_LEADS_SHEET_ID",
    top10_leads: "TOP10_LEADS_SHEET_ID",
    best_relocation_leads: "BEST_RELOCATION_LEADS_SHEET_ID",
    get_movers_leads: "GETMOVERS_LEADS_SHEET_ID",
    main_site: "MAINSITE_LEADS_SHEET_ID",
  },
} as const;

export type SourceLeadSheetEnvVar =
  | "TBM_LEADS_SHEET_ID"
  | "TBM_PRIME_LEADS_SHEET_ID"
  | "TOP10_LEADS_SHEET_ID"
  | "BEST_RELOCATION_LEADS_SHEET_ID"
  | "GETMOVERS_LEADS_SHEET_ID"
  | "MAINSITE_LEADS_SHEET_ID";

export type SheetContainerEnvVar =
  | "MASTER_LEADS_SHEET_ID"
  | "MASTER_BOOKED_SHEET_ID"
  | SourceLeadSheetEnvVar;

export type RuntimeSheetContainerEnvVar =
  | SheetContainerEnvVar
  | `TEST_${SheetContainerEnvVar}`;

export const FORM_SHEET_HEADERS = [
  "Timestamp",
  "Name",
  "Pickup Zip",
  "Destination Zip",
  "Pickup State",
  "Delivery State",
  "Local",
  "Move Date",
  "Phone Number",
  "Email",
  "Quoted",
  "Cubic Feet",
  "Booked",
  "OVER 2000",
  "OVER 4000",
  "Booked Date",
  "Cancelled",
  "Mongo ID",
  "Ref No",
  "Source Company",
  "Bad Lead",
  "Sales Rep",
] as const;

export const FORM_LEAD_BAD_LEAD_REASONS = [
  "disconnected_number",
  "bad_phone_email_name",
  "auto_only",
  "international_move",
  "duplicate_form",
  "legacy_bad_tab",
] as const;

export type FormLeadBadLeadReason = (typeof FORM_LEAD_BAD_LEAD_REASONS)[number];

export const FORM_LEAD_BAD_LEAD_SHEET_LABELS = {
  disconnected_number: "D/C number",
  bad_phone_email_name: "Bad Phone-Email-Name",
  auto_only: "Auto Only",
  international_move: "International Move",
  duplicate_form: "Duplicate Forms",
  legacy_bad_tab: "Legacy Bad Tab",
} as const satisfies Record<FormLeadBadLeadReason, string>;

/** Historical checker notes use both "Duplicate" and "Duplicate Form". */
export function isDuplicateFormReason(value: unknown): boolean {
  return typeof value === "string" && /^duplicate(?:[ _]+forms?)?$/i.test(value.trim());
}

export function formatFormLeadBadLeadReason(
  reason?: FormLeadBadLeadReason | null,
): string {
  return reason ? FORM_LEAD_BAD_LEAD_SHEET_LABELS[reason] : "";
}

export const CALL_SHEET_HEADERS = [
  "Timestamp",
  "Job No",
  "Phone Number",
  "Duration",
  "Booked",
  "Booked Date",
  "Over 2000",
  "Over 4000",
  "Cancelled",
  "Local",
  "Cubic Feet",
  "Mongo ID",
  "Source Company",
  "FormFill",
  "Sales Rep",
] as const;

export const BOOKED_SHEET_HEADERS = [
  "Timestamp",
  "Agent",
  "SplitAgent",
  "Binder Amount",
  "Split",
  "Book Date",
  "Job No",
  "Customer Name",
  "Deposit Amount",
  "Merchant",
  "Source",
  "Mongo ID",
  "Mongo Lead ID",
  "Local",
  "Cancelled",
] as const;

export const CANCELLED_SHEET_HEADERS = [
  "Timestamp",
  "Agent",
  "Cancel Date",
  "Job No",
  "Customer Name",
  "Refund Amount",
  "Source",
  "Mongo ID",
  "Lead Mongo ID",
] as const;

export function showsMasterFormCubicFeet(priority: unknown): boolean {
  return priority === "1" || priority === "5";
}
