import { leadProblem } from "../bookings/bookingLeadLookup";
import { statedBookingSource } from "../bookings/bookingSource";
import type { LeadModel } from "./types";

export type ConnectSelectedLead = {
  lead_model: LeadModel;
  lead_id: string;
};

export type ConnectBookingView = {
  cancelled?: unknown;
  is_referral_booking?: boolean;
  is_leadless_booking?: boolean;
  booking_origin?: string | null;
  lead_ref?: unknown;
  lead_model?: unknown;
  domain_revision?: number;
  source?: unknown;
  employee_source_snapshot?: {
    lead_source_company?: unknown;
    source_granularity_id?: unknown;
    source_company?: unknown;
  } | null;
};

export type ConnectLeadView = {
  duplicate?: unknown;
  bad_lead?: unknown;
  cancelled?: unknown;
  booked?: unknown;
  created_on_unmatched?: unknown;
  lead_source_company?: unknown;
  source_granularity_id?: unknown;
  source_company?: unknown;
  source_company_label_snapshot?: unknown;
  source_granularity_label_snapshot?: unknown;
  crm_source_label_snapshot?: unknown;
};

export type ConnectSourceAssignment = {
  lead_source_company?: string;
  source_granularity_id?: string;
  /** `BookedLead.source`: a company slug, or the label a form booking stored. */
  source_text?: string;
};

export type ConnectEvaluation =
  | { kind: "already_satisfied" }
  | { kind: "connect"; in_scope: boolean }
  | {
      kind: "reject";
      code: "IDENTITY_CONFLICT" | "VALIDATION_FAILED" | "DOMAIN_REVISION_CONFLICT";
      message: string;
    };

/**
 * Any active, non-referral Booking without a Lead, whichever form filed it. Wider than
 * `isGranotOfficialLeadlessBooking` on purpose: rep metrics and the Granot Owner commands keep that one.
 */
export function isConnectableLeadlessBooking(
  booking: ConnectBookingView | null | undefined,
): boolean {
  return booking?.is_leadless_booking === true
    && booking.is_referral_booking !== true
    && !booking.cancelled
    && !booking.lead_ref
    && !booking.lead_model;
}

export function isEligibleConnectLead(
  lead: ConnectLeadView | null | undefined,
  leadModel: LeadModel,
): boolean {
  return Boolean(lead) && leadProblem(lead!, leadModel) === null;
}

/**
 * A booking filed in Vantage's own forms names its source by hand, or not at all. The Owner picks its lead without
 * explaining a source difference; the difference is still recorded on the closed lead case.
 */
export function connectNeedsOverrideReason(booking: ConnectBookingView, inScope: boolean): boolean {
  return !inScope && booking.booking_origin !== "owner_booking" && booking.booking_origin !== "employee_booking";
}

export function bookingSourceAssignment(
  booking: ConnectBookingView,
  linkScope?: { lead_source_company?: unknown; source_granularity_id?: unknown } | null,
): ConnectSourceAssignment {
  if (linkScope?.lead_source_company) {
    return {
      lead_source_company: String(linkScope.lead_source_company),
      ...(linkScope.source_granularity_id
        ? { source_granularity_id: String(linkScope.source_granularity_id) }
        : {}),
    };
  }
  const snapshot = booking.employee_source_snapshot;
  if (snapshot?.lead_source_company) {
    return {
      lead_source_company: String(snapshot.lead_source_company),
      ...(snapshot.source_granularity_id
        ? { source_granularity_id: String(snapshot.source_granularity_id) }
        : {}),
    };
  }
  const text = typeof booking.source === "string" ? statedBookingSource(booking.source) : undefined;
  return text ? { source_text: text } : {};
}

export function leadMatchesBookingSource(
  lead: ConnectLeadView,
  assignment: ConnectSourceAssignment,
): boolean {
  if (assignment.lead_source_company) {
    if (String(lead.lead_source_company ?? "") !== assignment.lead_source_company) {
      return false;
    }
    if (assignment.source_granularity_id) {
      return String(lead.source_granularity_id ?? "") === assignment.source_granularity_id;
    }
    return true;
  }
  if (assignment.source_text) {
    const text = assignment.source_text.toLowerCase();
    return [
      lead.source_company,
      lead.source_company_label_snapshot,
      lead.source_granularity_label_snapshot,
      lead.crm_source_label_snapshot,
    ].some((value) => typeof value === "string" && value.trim().toLowerCase() === text);
  }
  return true;
}

export function validConnectOverride(value?: string): boolean {
  return Boolean(value && value === value.trim() && value.length >= 10 && value.length <= 500);
}

export function sameAttachedLead(
  booking: ConnectBookingView,
  selected: ConnectSelectedLead,
): boolean {
  return String(booking.lead_ref ?? "") === selected.lead_id
    && booking.lead_model === selected.lead_model;
}

export function evaluateConnectPreconditions(input: {
  booking: ConnectBookingView | null;
  expected_booking_revision: number;
  selected_lead: ConnectSelectedLead;
  lead: ConnectLeadView | null;
  lead_owned_by_other_booking: boolean;
  source_assignment?: ConnectSourceAssignment;
  out_of_scope_override_reason?: string;
}): ConnectEvaluation {
  const booking = input.booking;
  if (!booking) {
    return { kind: "reject", code: "IDENTITY_CONFLICT", message: "Booking was not found" };
  }
  if (booking.cancelled) {
    return { kind: "reject", code: "IDENTITY_CONFLICT", message: "Cancelled Bookings cannot connect a lead" };
  }
  if (booking.is_referral_booking === true) {
    return { kind: "reject", code: "IDENTITY_CONFLICT", message: "Referral Bookings stay without a stored lead" };
  }
  if (sameAttachedLead(booking, input.selected_lead)) {
    return { kind: "already_satisfied" };
  }
  if (booking.lead_ref && !sameAttachedLead(booking, input.selected_lead)) {
    return {
      kind: "reject",
      code: "IDENTITY_CONFLICT",
      message: "This Booking already has a different stored lead",
    };
  }
  if (!isConnectableLeadlessBooking(booking)) {
    return { kind: "reject", code: "IDENTITY_CONFLICT", message: "Booking is not a connectable Leadless Booking" };
  }
  if (booking.domain_revision !== input.expected_booking_revision) {
    return {
      kind: "reject",
      code: "DOMAIN_REVISION_CONFLICT",
      message: "Booking revision changed",
    };
  }
  if (!isEligibleConnectLead(input.lead, input.selected_lead.lead_model)) {
    return { kind: "reject", code: "IDENTITY_CONFLICT", message: "Selected Lead is not eligible" };
  }
  if (input.lead_owned_by_other_booking) {
    return {
      kind: "reject",
      code: "IDENTITY_CONFLICT",
      message: "Selected Lead is already attached to another Booking",
    };
  }
  const assignment = input.source_assignment ?? bookingSourceAssignment(booking);
  const inScope = leadMatchesBookingSource(input.lead!, assignment);
  if (connectNeedsOverrideReason(booking, inScope) && !validConnectOverride(input.out_of_scope_override_reason)) {
    return {
      kind: "reject",
      code: "VALIDATION_FAILED",
      message: "Out-of-scope Lead selection requires an override reason",
    };
  }
  return { kind: "connect", in_scope: inScope };
}
