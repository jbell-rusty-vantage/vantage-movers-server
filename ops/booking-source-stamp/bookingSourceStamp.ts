/**
 * One-off: stamp `BookedLead.source_granularity` on existing bookings so Master Booked's Source
 * cell shows one spelling (Owner decision 2026-12-20). Granot picks the granularity when it knows
 * the job; otherwise what staff entered, then the lead's own granularity, then Referral.
 * Pure planning lives here; `cli.ts` does the reads and writes.
 */
import { createHash } from "node:crypto";
import { bookedLeadSourceCell } from "../../src/services/googleSheets/projections/bookedLeadRow";
import type { BookedLeadSheetSource } from "../../src/services/googleSheets/types";

export type Basis = "granot" | "booking_input" | "lead_origin" | "referral";
export type Granularity = { id: string; key: string; label: string; company_id: string };

export type BookingInput = {
  _id: string;
  job_no: string | null;
  normalized_job_no: string | null;
  source: string;
  lead_model: "FormLead" | "CallLead" | null;
  local: string | null;
  is_referral_booking: boolean;
  domain_revision: number;
  has_stamp: boolean;
  employee_granularity_id: string | null;
  employee_label: string | null;
  lead_granularity_id: string | null;
  granot_granularity_id: string | null;
};

export type StampItem = {
  booking_id: string;
  job_no: string | null;
  expected_revision: number;
  current_cell: string;
  label: string;
  basis: Basis;
  granularity_id: string | null;
  granularity_key: string | null;
  lead_source_company: string | null;
  changes_cell: boolean;
  /** Granot and the lead's own granularity disagree (a source conflict, e.g. Top10 vs 10best). */
  granot_differs_from_lead: boolean;
};

export type StampPlan = {
  database: string;
  generated_at: string;
  checksum: string;
  totals: Record<string, number>;
  items: StampItem[];
  unresolved: Array<{ booking_id: string; job_no: string | null; source: string; reason: string }>;
};

export function resolveStamp(b: BookingInput, granularities: Map<string, Granularity>):
  { label: string; basis: Basis; granularity: Granularity | null } | null {
  if (b.is_referral_booking || b.source.trim().toLowerCase() === "referral") {
    return { label: "Referral", basis: "referral", granularity: null };
  }
  const pick = (id: string | null) => (id ? granularities.get(id) ?? null : null);
  const granot = pick(b.granot_granularity_id);
  if (granot) return { label: granot.label, basis: "granot", granularity: granot };
  const entered = pick(b.employee_granularity_id);
  if (entered) return { label: entered.label, basis: "booking_input", granularity: entered };
  const lead = pick(b.lead_granularity_id);
  if (lead) return { label: lead.label, basis: "lead_origin", granularity: lead };
  return null;
}

function currentCell(b: BookingInput): string {
  return bookedLeadSourceCell({
    _id: b._id, timestamp: new Date(0), book_date: new Date(0), total_binder_amount: 0, deposit_amount: 0, merchant: "",
    source: b.source, lead_model: b.lead_model, local: b.local, is_referral_booking: b.is_referral_booking,
    employee_source_snapshot: b.employee_label ? { crm_source_label_snapshot: b.employee_label } : null,
  } as BookedLeadSheetSource);
}

export function checksumItems(items: StampItem[]): string {
  return createHash("sha256").update(JSON.stringify(items)).digest("hex");
}

export function planBookingSourceStamp(
  bookings: BookingInput[],
  granularities: Map<string, Granularity>,
  database: string,
  now = new Date(),
): StampPlan {
  const items: StampItem[] = [];
  const unresolved: StampPlan["unresolved"] = [];
  for (const b of [...bookings].sort((x, y) => x._id.localeCompare(y._id))) {
    if (b.has_stamp) continue;
    const stamp = resolveStamp(b, granularities);
    if (!stamp) {
      unresolved.push({ booking_id: b._id, job_no: b.job_no, source: b.source, reason: "no Granot, entered or lead granularity" });
      continue;
    }
    const cell = currentCell(b);
    const lead = b.lead_granularity_id ? granularities.get(b.lead_granularity_id) : undefined;
    items.push({
      booking_id: b._id,
      job_no: b.job_no,
      expected_revision: b.domain_revision,
      current_cell: cell,
      label: stamp.label,
      basis: stamp.basis,
      granularity_id: stamp.granularity?.id ?? null,
      granularity_key: stamp.granularity?.key ?? null,
      lead_source_company: stamp.granularity?.company_id ?? null,
      changes_cell: cell !== stamp.label,
      granot_differs_from_lead: stamp.basis === "granot" && Boolean(lead) && lead!.id !== stamp.granularity!.id,
    });
  }
  const count = (f: (i: StampItem) => boolean) => items.filter(f).length;
  return {
    database,
    generated_at: now.toISOString(),
    checksum: checksumItems(items),
    totals: {
      bookings: bookings.length,
      already_stamped: bookings.filter((b) => b.has_stamp).length,
      to_stamp: items.length,
      cell_changes: count((i) => i.changes_cell),
      granot: count((i) => i.basis === "granot"),
      booking_input: count((i) => i.basis === "booking_input"),
      lead_origin: count((i) => i.basis === "lead_origin"),
      referral: count((i) => i.basis === "referral"),
      granot_differs_from_lead: count((i) => i.granot_differs_from_lead),
      unresolved: unresolved.length,
    },
    items,
    unresolved,
  };
}
