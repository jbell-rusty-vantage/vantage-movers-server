/**
 * Owner refunds → Vantage Cancellations backfill (one-off, Owner-approved).
 *
 * Input: the reviewed CSV `refunds-to-cancellations.csv` produced by the
 * read-only analysis (workspace outputs/to-finish-refunds-2026-12-20). Each row
 * is one job from the Owner's "Booked Deal Form (Responses)" Refunds tab,
 * already matched to a Mongo Booking.
 *
 * Flow:
 *   1. plan  — read-only. Loads every selected Booking and checks the row still
 *              holds: same job digits, not cancelled, deposit equals the refund.
 *              Prints a plan with a checksum and the database name.
 *   2. apply — needs the plan checksum, the expected database and an Owner/Admin
 *              actor. Re-checks each Booking, then runs the normal
 *              `createCancellation` domain command (revisions, Entity Changes,
 *              Master Booked sheet sync) with a deterministic idempotency key, so a
 *              re-run never creates a second Cancellation.
 *
 * Only rows of the selected tiers whose `approve (Y/N)` cell is Y are applied.
 * The plan reports unapproved rows separately so the dry run is still useful.
 */
import { createHash } from "node:crypto";
import type { CanonicalCommandContext } from "../../src/services/domainCommands/types";
import type { DurableActor } from "../../src/services/durableWork/types";

export const OWNER_REFUNDS_BACKFILL_VERSION = "owner-refunds-backfill-v1";
export const DEFAULT_TIERS = ["A1_strong"] as const;

export type RefundCsvRow = Record<string, string>;

export type BookingSnapshot = {
  _id: string;
  job_no: string | null;
  normalized_job_no?: string | null;
  deposit_amount: number | null;
  cancelled: string | null;
  domain_revision: number;
};

export type PlanItem = {
  owner_rows: string;
  job: string;
  customer_initials: string;
  booked_lead: string;
  approved: boolean;
  action: "create_cancellation" | "skip";
  skip_reason?: string;
  expected_revision: number | null;
  cancellation: {
    booked_lead: string;
    cancel_date: string;
    refund_amount: number;
    reason: string;
    notes: string;
    cancelled_by: string;
  };
};

export type RefundsPlan = {
  version: typeof OWNER_REFUNDS_BACKFILL_VERSION;
  database: string;
  source_csv_sha256: string;
  tiers: string[];
  items: PlanItem[];
  totals: {
    rows_in_tiers: number;
    to_create: number;
    to_create_amount: number;
    unapproved: number;
    skipped: number;
    skipped_by_reason: Record<string, number>;
  };
  checksum: string;
};

export type RefundsDependencies = {
  connect(): Promise<void>;
  database(): string;
  loadBooking(id: string): Promise<BookingSnapshot | null>;
  createCancellation(input: { data: Record<string, unknown>; context: CanonicalCommandContext }): Promise<unknown>;
};

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): RefundCsvRow[] {
  const rows: string[][] = [];
  let field = "", row: string[] = [], quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v !== "")) rows.push(row);
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map((values) => Object.fromEntries(header.map((h, j) => [h.trim(), (values[j] ?? "").trim()])));
}

const digits = (value: unknown) => String(value ?? "").match(/\d{7}/)?.[0] ?? "";
const money = (value: number) => Math.round(value * 100) / 100;
const sha256 = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]!.toUpperCase()).join("");

const REASONS: Record<string, string> = { refunded: "Refunded", voided: "Voided", chargeback: "Chargeback" };

function cancellationFromRow(row: RefundCsvRow): PlanItem["cancellation"] {
  const kind = row.kind?.toLowerCase() ?? "";
  return {
    booked_lead: row.mongo_booking_id ?? "",
    cancel_date: row.proposed_cancel_date ?? "",
    refund_amount: money(Number(row.proposed_refund_amount)),
    reason: REASONS[kind] ?? "Refunded",
    notes: `Backfill from the Owner's Booked Deal Form (Responses) Refunds tab, row ${row.owner_rows} (status "${row.status}", requested ${row.refund_request_date}).`,
    cancelled_by: "Owner refunds backfill",
  };
}

export function planChecksum(plan: Omit<RefundsPlan, "checksum"> | RefundsPlan): string {
  const { checksum: _ignored, ...body } = plan as RefundsPlan;
  return sha256(body);
}

/** Read-only. Never writes. */
export async function planOwnerRefundsBackfill(input: {
  csvText: string;
  tiers?: readonly string[];
}, deps: RefundsDependencies): Promise<RefundsPlan> {
  const tiers = [...(input.tiers ?? DEFAULT_TIERS)];
  await deps.connect();
  const rows = parseCsv(input.csvText).filter((row) => tiers.includes(row.tier ?? ""));
  const items: PlanItem[] = [];
  const seenBookings = new Set<string>();
  for (const row of rows) {
    const cancellation = cancellationFromRow(row);
    const approved = /^y(es)?$/i.test(row["approve (Y/N)"] ?? "");
    const item: PlanItem = {
      owner_rows: row.owner_rows ?? "", job: digits(row.job), customer_initials: initials(row.customer ?? ""),
      booked_lead: cancellation.booked_lead, approved, action: "skip", expected_revision: null, cancellation,
    };
    const skip = (reason: string) => { item.skip_reason = reason; items.push(item); };
    if (!/^[a-f0-9]{24}$/i.test(cancellation.booked_lead)) { skip("no_booking_id"); continue; }
    if (seenBookings.has(cancellation.booked_lead)) { skip("duplicate_booking_in_csv"); continue; }
    seenBookings.add(cancellation.booked_lead);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cancellation.cancel_date)) { skip("no_cancel_date"); continue; }
    if (!(cancellation.refund_amount > 0)) { skip("no_refund_amount"); continue; }
    const booking = await deps.loadBooking(cancellation.booked_lead);
    if (!booking) { skip("booking_not_found"); continue; }
    if (digits(booking.normalized_job_no ?? booking.job_no) !== item.job) { skip("job_number_changed"); continue; }
    if (booking.cancelled) { skip("already_cancelled"); continue; }
    if (Math.abs(Number(booking.deposit_amount ?? 0) - cancellation.refund_amount) > 1) { skip("deposit_changed"); continue; }
    item.expected_revision = Number(booking.domain_revision ?? 0);
    if (!approved) { skip("not_approved"); continue; }
    item.action = "create_cancellation";
    items.push(item);
  }
  const create = items.filter((i) => i.action === "create_cancellation");
  const skipped = items.filter((i) => i.action === "skip");
  const plan: Omit<RefundsPlan, "checksum"> = {
    version: OWNER_REFUNDS_BACKFILL_VERSION,
    database: deps.database(),
    source_csv_sha256: sha256(input.csvText),
    tiers,
    items,
    totals: {
      rows_in_tiers: rows.length,
      to_create: create.length,
      to_create_amount: money(create.reduce((s, i) => s + i.cancellation.refund_amount, 0)),
      unapproved: skipped.filter((i) => i.skip_reason === "not_approved").length,
      skipped: skipped.length,
      skipped_by_reason: skipped.reduce<Record<string, number>>((t, i) => { t[i.skip_reason!] = (t[i.skip_reason!] ?? 0) + 1; return t; }, {}),
    },
  };
  return { ...plan, checksum: planChecksum(plan) };
}

export async function applyOwnerRefundsBackfill(plan: RefundsPlan, options: {
  checksum: string;
  expectedDatabase: string;
  actor: DurableActor;
}, deps: RefundsDependencies) {
  await deps.connect();
  if (plan.version !== OWNER_REFUNDS_BACKFILL_VERSION || plan.checksum !== options.checksum || planChecksum(plan) !== options.checksum) {
    throw new Error("Plan checksum or version mismatch: re-run the dry run and pass its checksum");
  }
  if (plan.database !== deps.database() || deps.database() !== options.expectedDatabase) {
    throw new Error(`Database mismatch: plan ${plan.database}, connected ${deps.database()}, expected ${options.expectedDatabase}`);
  }
  if (!(options.actor.actor_type === "owner" || options.actor.actor_type === "admin")) {
    throw new Error("Applying requires an Owner or Admin actor");
  }
  const created: string[] = [], skipped: Array<{ booked_lead: string; reason: string }> = [], failed: Array<{ booked_lead: string; error: string }> = [];
  for (const item of plan.items.filter((i) => i.action === "create_cancellation" && i.approved)) {
    const live = await deps.loadBooking(item.booked_lead);
    if (!live) { skipped.push({ booked_lead: item.booked_lead, reason: "booking_not_found" }); continue; }
    if (live.cancelled) { skipped.push({ booked_lead: item.booked_lead, reason: "already_cancelled" }); continue; }
    if (Number(live.domain_revision ?? 0) !== item.expected_revision) { skipped.push({ booked_lead: item.booked_lead, reason: "revision_changed_since_plan" }); continue; }
    const payloadChecksum = sha256({ plan: plan.checksum, cancellation: item.cancellation });
    const context: CanonicalCommandContext = {
      command_id: `owner-refunds:${payloadChecksum.slice(0, 32)}`,
      idempotency_key: `owner-refunds:${item.booked_lead}:${item.owner_rows}`,
      payload_checksum: payloadChecksum,
      actor: options.actor,
      initiator: options.actor,
      provenance: { origin: "vantage_admin", run_id: null, source_receipt_id: null, source_connection_key: null },
    };
    try {
      await deps.createCancellation({ data: { ...item.cancellation }, context });
      created.push(item.booked_lead);
    } catch (error) {
      failed.push({ booked_lead: item.booked_lead, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { created, skipped, failed };
}
