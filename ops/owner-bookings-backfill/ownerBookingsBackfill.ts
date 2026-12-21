/**
 * Owner bookings backfill (B3b, one-off, Owner-approved). Design: workspace
 * outputs/restructure-proposal-2026-12-20/E-backfill-mechanics.md; decisions D1–D8.
 *
 * Input: a frozen JSON pull of the Owner's "Booked Deal Form (Responses)" workbook (`owner.json`,
 * tabs Booked Deals, Auto Deals, Refunds, QA Deals, Chargeback Sheet). Never the live sheet.
 *
 *   plan     read-only. Groups the Owner rows by job digits, keeps the jobs in the date window that
 *            no booking holds, classifies them and builds each booking payload. Batches of 50
 *            (straight and multi-row first, refund pairs last), each with its own checksum.
 *   apply    one batch, only rows marked approve=Y in the review CSV, bound to the plan checksum,
 *            the batch checksum, the database and an Owner/Admin actor. Refuses while an earlier
 *            batch has approved rows not yet booked. Writes through `backfillOwnerBooking`, then the
 *            refund cancellation for refunded jobs. Returns a receipt.
 *   rollback deletes only the receipt's bookings that this run created and nobody edited since
 *            (normal delete: cascades the cancellation and queues Sheet tombstones).
 *
 * Buckets: A one row (or identical duplicates) · B two-agent split, or a same-day correction ·
 * H later extra payments (held until `payments[]` exists, D1/B9) · C needs a decision (catalog,
 * source, mixed rows, no deposit, no refund date) · X also on Auto Deals (never created).
 * Leads: never linked here. Strong evidence (exact Call job, Best Relocation LID) is listed as
 * `lead_candidate`; connect it afterwards through Connect lead (D4: name-only matches stay unlinked).
 */
import { createHash } from "node:crypto";
import type { CanonicalCommandContext } from "../../src/services/domainCommands/types";
import type { DurableActor } from "../../src/services/durableWork/types";

export const OWNER_BOOKINGS_BACKFILL_VERSION = "owner-bookings-backfill-v1";
export const DEFAULT_BATCH_SIZE = 50;

/** Owner form label → catalog merchant name (E §4). Zelle needs a catalog merchant first (D3). */
export const MERCHANT_MAP: Record<string, string> = {
  "elavon cc": "Elavon",
  "elavon echeck": "Elavon",
  "paper check wf": "Paper Check",
  "cardpointe cc": "Cardpointe",
  seamless: "Seamless",
  "wire transfer / ach": "Wire Transfer ACH",
  "maverick cc": "Maverick",
  zelle: "Zelle",
};

export type OwnerRow = Record<string, string | number | undefined> & { __row: number };
export type OwnerWorkbook = Record<string, OwnerRow[]>;

export type CatalogEntry = { id: string; name: string; normalized_name: string; aliases: string[]; active: boolean };
export type GranularityEntry = { id: string; crm_label: string; channel: "form" | "call"; active: boolean; company_slug: string; priority: number };
export type LeadView = { model: "FormLead" | "CallLead"; id: string; eligible: boolean };

export type PlanSnapshot = {
  database: string;
  /** Job digits already held by a booking (job_digits and job_aliases). */
  bookedDigits: Set<string>;
  /** Existing bookings by `customerKey` of their customer name, to catch one sale filed under another job. */
  bookedByCustomer: Map<string, Array<{ job_no: string; book_date: string }>>;
  agents: CatalogEntry[];
  merchants: CatalogEntry[];
  granularities: GranularityEntry[];
  callsByDigits: Map<string, LeadView[]>;
  formsByLid: Map<string, LeadView[]>;
  openGranotCasesByDigits: Map<string, string[]>;
};

export type Bucket = "A" | "B" | "H" | "C" | "X";

export type BookingPayload = {
  job_no: string;
  book_date: string;
  owner_timestamp: string;
  customer_name: string;
  agent_allocations: Array<{ agent_name: string; binder_amount: number }>;
  deposit_amount: number;
  merchant: string;
  referral: boolean;
  source_granularity_id?: string;
  owner_rows: number[];
};

export type CancellationPayload = { cancel_date: string; refund_amount: number; reason: string; owner_row: number };

export type PlanItem = {
  job_digits: string;
  bucket: Bucket;
  shape: string;
  book_date: string;
  customer_name: string;
  deposit_total: number;
  reasons: string[];
  flags: string[];
  rows: Array<{ row: number; agent: string; date: string; deposit: number; binder: number; merchant: string; source: string }>;
  payload: BookingPayload | null;
  cancellation: CancellationPayload | null;
  lead_candidate: (LeadView & { via: "call_job_no" | "form_lid" }) | null;
  open_granot_cases: string[];
};

export type Plan = {
  version: typeof OWNER_BOOKINGS_BACKFILL_VERSION;
  generated_at: string;
  database: string;
  owner_sha256: string;
  owner_sheet: string;
  window: { from: string; to: string };
  batches: Array<{ batch: number; jobs: string[]; checksum: string }>;
  items: PlanItem[];
  totals: Record<string, number>;
  checksum: string;
};

const sha256 = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const round = (n: number) => Math.round(n * 100) / 100;
const text = (v: unknown) => String(v ?? "").trim();
const norm = (v: unknown) => text(v).toLowerCase().replace(/\s+/g, " ");
export const money = (v: unknown) => round(Number(text(v).replace(/[$,\s]/g, "") || 0));
export const jobDigits = (v: unknown) => text(v).match(/\d{7}/)?.[0] ?? "";
/** "Anthony  McCrory" and "anthony mccrory" → "anthony mccrory"; letters only. */
export const customerKey = (v: unknown) => text(v).toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean).join(" ");
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;

/** "9/10/2026" or "2026-09-10" → "2026-09-10". */
export function isoDate(v: unknown): string {
  const s = text(v);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!m) return "";
  const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
  return `${y}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
}

/** "9/10/2026 10:42:52" → "2026-09-10T10:42:52" (Florida wall clock). */
export function isoTimestamp(v: unknown, fallbackDate: string): string {
  const date = isoDate(v) || fallbackDate;
  const t = text(v).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  return `${date}T${t ? `${t[1]!.padStart(2, "0")}:${t[2]}:${t[3] ?? "00"}` : "12:00:00"}`;
}

function resolveCatalog(name: string, catalog: CatalogEntry[]): CatalogEntry | null {
  const n = norm(name);
  const hits = catalog.filter((c) => c.normalized_name === n || c.aliases.includes(n));
  return hits.length === 1 ? hits[0]! : null;
}

/** Owner Lead Source → our granularity with that exact label; prefer active, then the label's channel. */
export function resolveGranularity(label: string, granularities: GranularityEntry[]): GranularityEntry | null {
  const n = norm(label);
  const channel = /inbound|call/.test(n) ? "call" : "form";
  const hits = granularities
    .filter((g) => norm(g.crm_label) === n)
    .sort((a, b) => Number(b.active) - Number(a.active) || Number(b.channel === channel) - Number(a.channel === channel) || b.priority - a.priority);
  return hits[0] ?? null;
}

const REFUND_REASON = (status: string) =>
  /charg?e?back|cb911/i.test(status) ? "Chargeback" : /void/i.test(status) ? "Voided" : "Refunded";

type Row = PlanItem["rows"][number] & { timestamp: string; customer: string; lid: string; raw_job: string; refunded: string; refund_date: string };

function ownerRows(workbook: OwnerWorkbook): Map<string, Row[]> {
  const byJob = new Map<string, Row[]>();
  for (const r of workbook["Booked Deals"] ?? []) {
    const digits = jobDigits(r["Job Number:"]);
    if (!digits) continue;
    const date = isoDate(r["Book Date"]) || isoDate(r.Timestamp);
    const row: Row = {
      row: Number(r.__row), agent: text(r.Agent), date, deposit: money(r["Deposit Amount"]), binder: money(r["Binder Amount"]),
      merchant: text(r.Merchant), source: text(r["Lead Source"]), timestamp: isoTimestamp(r.Timestamp, date),
      customer: text(r["Customer Name"]), lid: text(r.LID), raw_job: text(r["Job Number:"]).toUpperCase().replace(/\s+/g, ""),
      refunded: text(r.Refunded), refund_date: isoDate(r["Refund Date"]),
    };
    (byJob.get(digits) ?? byJob.set(digits, []).get(digits)!).push(row);
  }
  for (const rows of byJob.values()) rows.sort((a, b) => a.date.localeCompare(b.date) || a.timestamp.localeCompare(b.timestamp) || a.row - b.row);
  return byJob;
}

function shapeOf(rows: Row[]): { shape: string; used: Row[] } {
  const distinct = rows.filter((r, i) => rows.findIndex((x) => x.agent === r.agent && x.date === r.date && x.deposit === r.deposit && x.binder === r.binder) === i);
  if (distinct.length === 1) return { shape: rows.length > 1 ? "identical_duplicate_rows" : "single_row", used: distinct };
  const agents = new Set(distinct.map((r) => norm(r.agent)));
  if (agents.size === 1) {
    if (distinct.every((r) => r.date === distinct[0]!.date && r.deposit === distinct[0]!.deposit)) {
      return { shape: "same_day_correction", used: [distinct.at(-1)!] };
    }
    return { shape: "extra_payment_rows", used: distinct };
  }
  if (agents.size === 2 && distinct.length === 2) return { shape: "split_two_agents", used: distinct };
  return { shape: "mixed_multi_row", used: distinct };
}

export function planChecksum(plan: Omit<Plan, "checksum"> | Plan): string {
  const { checksum: _ignored, ...body } = plan as Plan;
  return sha256(body);
}

export function batchChecksum(items: PlanItem[]): string {
  return sha256(items.map((i) => ({ job: i.job_digits, payload: i.payload, cancellation: i.cancellation })));
}

/** Read-only and pure: the CLI loads the snapshot. */
export function planOwnerBookingsBackfill(input: {
  workbook: OwnerWorkbook;
  ownerText: string;
  ownerSheet: string;
  from: string;
  to: string;
  batchSize?: number;
  now?: Date;
}, snap: PlanSnapshot): Plan {
  const autoJobs = new Set((input.workbook["Auto Deals"] ?? []).map((r) => jobDigits(r["Job Number"])));
  const qaJobs = new Set((input.workbook["QA Deals"] ?? []).map((r) => jobDigits(r["Job Number:"])));
  const refunds = new Map<string, OwnerRow[]>();
  for (const tab of ["Refunds", "Chargeback Sheet"]) {
    for (const r of input.workbook[tab] ?? []) {
      const d = jobDigits(r["Job Number:"]);
      if (d) (refunds.get(d) ?? refunds.set(d, []).get(d)!).push({ ...r, __tab: tab } as OwnerRow);
    }
  }

  const items: PlanItem[] = [];
  for (const [digits, all] of ownerRows(input.workbook)) {
    const first = all[0]!;
    if (!all.some((r) => r.date >= input.from && r.date <= input.to) || first.date > input.to || snap.bookedDigits.has(digits)) continue;
    const { shape, used } = shapeOf(all);
    const reasons: string[] = [], flags: string[] = [];
    if (first.date < input.from) flags.push("first_row_before_window");
    if (qaJobs.has(digits)) flags.push("on_qa_deals");
    const sources = [...new Set(used.map((r) => norm(r.source)))];
    const merchants = [...new Set(used.map((r) => norm(r.merchant)))];
    if (merchants.length > 1) flags.push("merchants_differ_first_used");
    if (used.some((r) => r.binder > r.deposit + 0.009)) flags.push("binder_gt_deposit");

    const referral = sources.length === 1 && sources[0] === "referral";
    const granularity = referral ? null : resolveGranularity(used[0]!.source, snap.granularities);
    if (sources.length > 1) reasons.push("several_lead_sources");
    else if (!referral && !granularity) reasons.push(`source_unresolved:${used[0]!.source}`);
    const merchantName = MERCHANT_MAP[merchants[0] ?? ""];
    const merchant = merchantName ? resolveCatalog(merchantName, snap.merchants) : null;
    if (!merchant) reasons.push(`merchant_unresolved:${used[0]!.merchant}`);

    const byAgent = new Map<string, { agent: CatalogEntry | null; owner: string; binder: number }>();
    for (const r of used) {
      const key = norm(r.agent);
      const entry = byAgent.get(key) ?? { agent: resolveCatalog(r.agent, snap.agents), owner: r.agent, binder: 0 };
      entry.binder = round(entry.binder + r.binder);
      byAgent.set(key, entry);
    }
    for (const a of byAgent.values()) {
      if (!a.agent) reasons.push(`agent_unresolved:${a.owner}`);
      else if (!a.agent.active) flags.push(`inactive_agent:${a.agent.name}`);
    }
    if (shape === "mixed_multi_row") reasons.push("mixed_rows");
    const depositTotal = round(used.reduce((s, r) => s + r.deposit, 0));
    if (!(depositTotal > 0)) reasons.push("zero_deposit");
    if (!first.customer) reasons.push("no_customer_name");
    const names = [first.customer, ...first.customer.split(/[/&]/)].map(customerKey).filter(Boolean);
    const sameCustomer = names.flatMap((k) => snap.bookedByCustomer.get(k) ?? []).find((b) => !b.book_date || daysApart(b.book_date, first.date) <= 45);
    if (sameCustomer) reasons.push(`same_customer_booked_on:${sameCustomer.job_no}`);

    let cancellation: CancellationPayload | null = null;
    const refundRows = refunds.get(digits) ?? [];
    if (refundRows.length || all.some((r) => /refund/i.test(r.refunded))) {
      const status = text(refundRows[0]?.Status);
      if (/^no refund$/i.test(status)) flags.push("refunds_tab_says_no_refund");
      else {
        const date = isoDate(refundRows[0]?.["Refund Request Date"]) || all.find((r) => r.refund_date)?.refund_date || "";
        const tabAmount = round(refundRows.reduce((s, r) => s + money(r["Deposit Amount"]), 0));
        const amount = tabAmount > 0 ? tabAmount : depositTotal;
        if (tabAmount > 0 && Math.abs(tabAmount - depositTotal) > 1) flags.push("refund_amount_differs_from_deposit");
        if (/partial/i.test(status)) flags.push("partial_refund_check_amount");
        if (!date) reasons.push("refund_without_date");
        else cancellation = { cancel_date: date, refund_amount: amount, reason: REFUND_REASON(status), owner_row: Number(refundRows[0]?.__row ?? first.row) };
      }
    }

    let bucket: Bucket;
    if (autoJobs.has(digits)) bucket = "X";
    else if (reasons.length) bucket = "C";
    else if (shape === "extra_payment_rows") { bucket = "H"; reasons.push("extra_payments_wait_for_payments_ledger"); }
    else if (shape === "split_two_agents" || shape === "same_day_correction") bucket = "B";
    else bucket = "A";

    const calls = (snap.callsByDigits.get(digits) ?? []);
    const lid = all.map((r) => r.lid).find((l) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(l))?.toUpperCase();
    const forms = lid ? snap.formsByLid.get(lid) ?? [] : [];
    let lead_candidate: PlanItem["lead_candidate"] = null;
    if (calls.length === 1 && calls[0]!.eligible) lead_candidate = { ...calls[0]!, via: "call_job_no" };
    else if (forms.length === 1 && forms[0]!.eligible) lead_candidate = { ...forms[0]!, via: "form_lid" };
    else if (calls.length || forms.length) flags.push("lead_match_not_eligible_or_ambiguous");

    const creatable = bucket === "A" || bucket === "B";
    items.push({
      job_digits: digits,
      bucket,
      shape,
      book_date: first.date,
      customer_name: first.customer,
      deposit_total: depositTotal,
      reasons,
      flags,
      rows: all.map(({ row, agent, date, deposit, binder, merchant: m, source }) => ({ row, agent, date, deposit, binder, merchant: m, source })),
      payload: creatable ? {
        job_no: first.raw_job.match(/[A-Z]*\d{7}/)?.[0] ?? digits,
        book_date: first.date,
        owner_timestamp: first.timestamp,
        customer_name: first.customer,
        agent_allocations: [...byAgent.values()].map((a) => ({ agent_name: a.agent!.name, binder_amount: a.binder })),
        deposit_amount: depositTotal,
        merchant: merchant!.name,
        referral,
        ...(granularity ? { source_granularity_id: granularity.id } : {}),
        owner_rows: used.map((r) => r.row),
      } : null,
      cancellation: creatable ? cancellation : null,
      lead_candidate,
      open_granot_cases: snap.openGranotCasesByDigits.get(digits) ?? [],
    });
  }
  items.sort((a, b) => a.book_date.localeCompare(b.book_date) || a.job_digits.localeCompare(b.job_digits));

  const size = input.batchSize ?? DEFAULT_BATCH_SIZE;
  const ordered = [
    ...items.filter((i) => i.payload && !i.cancellation && i.bucket === "A"),
    ...items.filter((i) => i.payload && !i.cancellation && i.bucket === "B"),
    ...items.filter((i) => i.payload && i.cancellation),
  ];
  const batches: Plan["batches"] = [];
  for (let i = 0; i < ordered.length; i += size) {
    const chunk = ordered.slice(i, i + size);
    batches.push({ batch: batches.length + 1, jobs: chunk.map((c) => c.job_digits), checksum: batchChecksum(chunk) });
  }
  const count = (f: (i: PlanItem) => boolean) => items.filter(f).length;
  const sum = (f: (i: PlanItem) => boolean) => round(items.filter(f).reduce((s, i) => s + i.deposit_total, 0));
  const totals: Record<string, number> = {
    owner_only_jobs: items.length,
    deposits: sum(() => true),
    ...Object.fromEntries((["A", "B", "H", "C", "X"] as const).flatMap((b) => [[b, count((i) => i.bucket === b)], [`${b}_deposits`, sum((i) => i.bucket === b)]])),
    referral: count((i) => i.payload?.referral === true),
    refund_pairs: count((i) => Boolean(i.cancellation)),
    lead_candidates: count((i) => Boolean(i.lead_candidate)),
    open_granot_cases: count((i) => i.open_granot_cases.length > 0),
    batches: batches.length,
  };
  const plan: Omit<Plan, "checksum"> = {
    version: OWNER_BOOKINGS_BACKFILL_VERSION,
    generated_at: (input.now ?? new Date()).toISOString(),
    database: snap.database,
    owner_sha256: sha256(input.ownerText),
    owner_sheet: input.ownerSheet,
    window: { from: input.from, to: input.to },
    batches,
    items,
    totals,
  };
  return { ...plan, checksum: planChecksum(plan) };
}

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const REVIEW_HEADER = ["approve (Y/N)", "batch", "job", "bucket", "shape", "book_date", "customer", "agents", "deposit", "binder", "merchant", "source", "refund", "lead_candidate", "open_granot_cases", "flags", "reasons", "owner_rows"];

/** One row per item for the Owner, approve column blank. */
export function reviewCsv(plan: Plan): string {
  const batchOf = new Map(plan.batches.flatMap((b) => b.jobs.map((j) => [j, b.batch] as const)));
  const lines = [REVIEW_HEADER.join(",")];
  for (const i of plan.items) {
    const p = i.payload;
    lines.push([
      "", batchOf.get(i.job_digits) ?? "", i.job_digits, i.bucket, i.shape, i.book_date, i.customer_name,
      p ? p.agent_allocations.map((a) => a.agent_name).join("/") : [...new Set(i.rows.map((r) => r.agent))].join("/"),
      p?.deposit_amount ?? i.deposit_total, p ? round(p.agent_allocations.reduce((s, a) => s + a.binder_amount, 0)) : "",
      p?.merchant ?? i.rows[0]?.merchant, p?.referral ? "Referral" : i.rows[0]?.source,
      i.cancellation ? `${i.cancellation.reason} ${i.cancellation.refund_amount} on ${i.cancellation.cancel_date}` : "",
      i.lead_candidate ? `${i.lead_candidate.model} ${i.lead_candidate.id} (${i.lead_candidate.via})` : "",
      i.open_granot_cases.join(" "), i.flags.join(" "), i.reasons.join(" "), i.rows.map((r) => r.row).join(" "),
    ].map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

/** Job digits marked approve=Y in a review CSV (the first two columns are approve and batch, then job). */
export function approvedJobs(csvText: string): Set<string> {
  const approved = new Set<string>();
  for (const line of csvText.replace(/^\uFEFF/, "").split(/\r?\n/).slice(1)) {
    const cells = line.split(",");
    if (/^y(es)?$/i.test((cells[0] ?? "").trim()) && /^\d{7}$/.test((cells[2] ?? "").trim())) approved.add(cells[2]!.trim());
  }
  return approved;
}

export type ApplyDependencies = {
  connect(): Promise<void>;
  database(): string;
  bookingIdByDigits(digits: string): Promise<string | null>;
  loadBooking(id: string): Promise<{ domain_revision: number; booking_origin: string | null; plan_checksum: string | null; batch: number | null } | null>;
  backfill(input: { data: Record<string, unknown>; context: CanonicalCommandContext }): Promise<{ command: { status: string }; booking_id: string | null }>;
  createCancellation(input: { data: Record<string, unknown>; context: CanonicalCommandContext }): Promise<unknown>;
  deleteBooking(input: { booking_id: string; cascade: boolean; context: CanonicalCommandContext }): Promise<unknown>;
};

export type Receipt = {
  version: typeof OWNER_BOOKINGS_BACKFILL_VERSION;
  database: string;
  plan_checksum: string;
  batch: number;
  batch_checksum: string;
  approvals_sha256: string;
  applied_at: string;
  created: Array<{ job_digits: string; booking_id: string; status: string; refund: boolean; domain_revision: number }>;
  skipped: Array<{ job_digits: string; reason: string }>;
  failed: Array<{ job_digits: string; error: string }>;
};

function context(key: string, payload: unknown, actor: DurableActor, planChecksum: string): CanonicalCommandContext {
  const payloadChecksum = sha256(payload);
  return {
    command_id: `owner-bookings-backfill:${payloadChecksum.slice(0, 32)}`,
    idempotency_key: key,
    payload_checksum: payloadChecksum,
    actor,
    initiator: actor,
    provenance: { origin: "vantage_admin", run_id: planChecksum.slice(0, 16), source_receipt_id: null, source_connection_key: null },
  };
}

function assertBound(plan: Plan, o: { checksum: string; expectedDatabase: string; actor: DurableActor }, database: string) {
  if (plan.version !== OWNER_BOOKINGS_BACKFILL_VERSION || plan.checksum !== o.checksum || planChecksum(plan) !== o.checksum) {
    throw new Error("Plan checksum or version mismatch: re-run the dry run and pass its checksum");
  }
  if (plan.database !== database || database !== o.expectedDatabase) {
    throw new Error(`Database mismatch: plan ${plan.database}, connected ${database}, expected ${o.expectedDatabase}`);
  }
  if (o.actor.actor_type !== "owner" && o.actor.actor_type !== "admin") throw new Error("Applying requires an Owner or Admin actor");
}

export async function applyOwnerBookingsBatch(plan: Plan, o: {
  checksum: string;
  batch: number;
  batchChecksum: string;
  approvalsText: string;
  expectedDatabase: string;
  actor: DurableActor;
  now?: Date;
}, deps: ApplyDependencies): Promise<Receipt> {
  await deps.connect();
  assertBound(plan, o, deps.database());
  const batch = plan.batches.find((b) => b.batch === o.batch);
  const items = batch ? batch.jobs.map((j) => plan.items.find((i) => i.job_digits === j)!) : [];
  if (!batch || batch.checksum !== o.batchChecksum || batchChecksum(items) !== o.batchChecksum) {
    throw new Error(`Batch ${o.batch} checksum mismatch`);
  }
  const approved = approvedJobs(o.approvalsText);
  for (const earlier of plan.batches.filter((b) => b.batch < o.batch)) {
    for (const job of earlier.jobs.filter((j) => approved.has(j))) {
      if (!(await deps.bookingIdByDigits(job))) throw new Error(`Batch ${earlier.batch} has approved job ${job} not booked yet: apply it first`);
    }
  }
  const run = plan.checksum.slice(0, 16);
  const receipt: Receipt = {
    version: OWNER_BOOKINGS_BACKFILL_VERSION, database: plan.database, plan_checksum: plan.checksum, batch: o.batch,
    batch_checksum: o.batchChecksum, approvals_sha256: sha256(o.approvalsText), applied_at: (o.now ?? new Date()).toISOString(),
    created: [], skipped: [], failed: [],
  };
  for (const item of items) {
    if (!approved.has(item.job_digits)) { receipt.skipped.push({ job_digits: item.job_digits, reason: "not_approved" }); continue; }
    const { owner_rows, ...rest } = item.payload!;
    const data = { ...rest, provenance: { owner_sheet: plan.owner_sheet, owner_rows, plan_checksum: plan.checksum, batch: o.batch } };
    try {
      const existing = await deps.bookingIdByDigits(item.job_digits);
      if (existing) {
        const live = await deps.loadBooking(existing);
        if (live?.plan_checksum !== plan.checksum) { receipt.skipped.push({ job_digits: item.job_digits, reason: "job_now_booked" }); continue; }
      }
      const created = await deps.backfill({ data, context: context(`owner-bookings-backfill:v1:${run}:core:${item.job_digits}`, data, o.actor, plan.checksum) });
      const bookingId = created.booking_id ?? (await deps.bookingIdByDigits(item.job_digits));
      if (!bookingId || !(await deps.loadBooking(bookingId))) {
        receipt.failed.push({ job_digits: item.job_digits, error: "replayed_but_missing: rolled back earlier, re-plan" });
        continue;
      }
      if (item.cancellation) {
        const { owner_row, ...cancel } = item.cancellation;
        const cancelData = {
          booked_lead: bookingId, ...cancel, kind: "refund", cancelled_by: "Owner bookings backfill",
          notes: `Backfill from the Owner's Booked Deal Form (Responses), refund row ${owner_row}.`,
          provenance: { source: "owner_refunds", owner_row, plan_checksum: plan.checksum },
        };
        await deps.createCancellation({ data: cancelData, context: context(`owner-bookings-backfill:v1:${run}:core:${item.job_digits}:cancel`, cancelData, o.actor, plan.checksum) });
      }
      const live = await deps.loadBooking(bookingId);
      receipt.created.push({ job_digits: item.job_digits, booking_id: bookingId, status: created.command.status, refund: Boolean(item.cancellation), domain_revision: live?.domain_revision ?? 0 });
    } catch (error) {
      receipt.failed.push({ job_digits: item.job_digits, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return receipt;
}

export async function rollbackOwnerBookingsBatch(receipt: Receipt, o: {
  expectedDatabase: string;
  actor: DurableActor;
  forceAfterEdit?: boolean;
}, deps: ApplyDependencies) {
  await deps.connect();
  if (receipt.database !== deps.database() || deps.database() !== o.expectedDatabase) {
    throw new Error(`Database mismatch: receipt ${receipt.database}, connected ${deps.database()}, expected ${o.expectedDatabase}`);
  }
  if (o.actor.actor_type !== "owner" && o.actor.actor_type !== "admin") throw new Error("Rollback requires an Owner or Admin actor");
  const deleted: string[] = [], skipped: Array<{ job_digits: string; reason: string }> = [], failed: Array<{ job_digits: string; error: string }> = [];
  for (const c of receipt.created) {
    const live = await deps.loadBooking(c.booking_id);
    if (!live) { skipped.push({ job_digits: c.job_digits, reason: "already_gone" }); continue; }
    if (live.booking_origin !== "owner_backfill" || live.plan_checksum !== receipt.plan_checksum || live.batch !== receipt.batch) {
      skipped.push({ job_digits: c.job_digits, reason: "not_created_by_this_run" }); continue;
    }
    if (live.domain_revision !== c.domain_revision && !o.forceAfterEdit) { skipped.push({ job_digits: c.job_digits, reason: "edited_after_apply" }); continue; }
    const payload = { booking_id: c.booking_id, plan: receipt.plan_checksum, batch: receipt.batch };
    try {
      await deps.deleteBooking({ booking_id: c.booking_id, cascade: true, context: context(`owner-bookings-backfill:v1:${receipt.plan_checksum.slice(0, 16)}:rollback:${c.job_digits}`, payload, o.actor, receipt.plan_checksum) });
      deleted.push(c.booking_id);
    } catch (error) {
      failed.push({ job_digits: c.job_digits, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { deleted, skipped, failed };
}
