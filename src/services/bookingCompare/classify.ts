/**
 * Compare classifier (bookings restructure B7a, December 2026).
 *
 * Matches the Owner's "Booked Deal Form (Responses)" rows, Vantage bookings and Granot job facts
 * per job, and labels every difference. Pure: no Mongo, Sheets, GCS or clock. The run (B7b) loads
 * and normalizes the inputs (ISO dates, numbers) and stores the result; Conflicts (B8) reads it.
 *
 * Matching order: job digits ("P5559342" = "5559342") → a booking's `job_aliases` → the same sale
 * on another job (same book date, same deposit, and a shared name word or the same phone). Owner
 * rows carry no phone, so the phone comes from Granot's row for the Owner's job when there is one.
 *
 * Expected values: money, agents and book date expect the Owner's sheet. Source expects Granot
 * (decision: Granot is shadowed); without a Granot row a source difference has no expected side.
 * Deposit = first payment (decision D1): later Owner rows are extra payments until `payments[]`
 * lands (B9). When a booking carries `total_paid`, that is what meets the Owner's sum.
 */
import { bookingJobDigits, jobNumberDigitCore } from "../bookings/bookingIdentity";

export type OwnerBookedRow = {
  row: number;
  job: string;
  book_date: string;
  agent: string;
  customer: string;
  deposit: number;
  binder: number;
  source: string;
  refunded?: string;
  /** Compare ignores these two; `salesToFinalize.ts` files with them. */
  merchant?: string;
  lid?: string;
};
export type OwnerQaRow = { row: number; job: string; date: string; agent: string; customer: string; amount: number };
export type OwnerAutoRow = { row: number; job: string; book_date: string; agent: string; customer: string; deposit: number };
export type OwnerRefundRow = { row: number; job: string; date: string; customer: string; amount: number; status: string };
export type OwnerWorkbookRows = {
  booked: OwnerBookedRow[];
  qa?: OwnerQaRow[];
  auto?: OwnerAutoRow[];
  refunds?: OwnerRefundRow[];
};

export type VantageBooking = {
  id: string;
  job_no?: string | null;
  job_aliases?: string[];
  book_date: string;
  customer: string;
  phone?: string;
  deposit: number;
  binder: number;
  total_paid?: number;
  /** Primary agent first. */
  agents: string[];
  /** The label we print (`crm_label`, or "Referral"). */
  source: string;
  cancellation?: { date: string; refund_amount: number } | null;
};

export type GranotJob = {
  job_no: string;
  status?: string;
  book_date?: string;
  source?: string;
  rep?: string;
  customer?: string;
  phone?: string;
};

export type CompareOptions = {
  /** ISO date: Owner sales and bookings before it are out of scope. */
  from: string;
  /** ISO date: an Owner-only sale before it is a backfill "gap", from it on a missing booking. */
  currentFrom: string;
  /** Maps a source label to a comparable key (the registry granularity in B7b). */
  sourceKey?: (label: string) => string;
  /** Maps an agent name to a comparable key (the agent catalog in B7b). */
  agentKey?: (name: string) => string;
};

export type CompareKind =
  | "same_sale_other_job"
  | "owner_only"
  | "vantage_only"
  | "money"
  | "refund"
  | "auto_sale"
  | "source"
  | "agent"
  | "book_date"
  | "granot_status"
  | "granot_only"
  | "owner_data_issue"
  | "customer_name";
export type Severity = "money" | "check" | "info";

export type CompareFlag = {
  kind: CompareKind;
  detail: string;
  severity: Severity;
  amount_at_stake: number;
  expected?: "owner" | "granot";
  other_job?: string;
};

export type OwnerShape =
  | "single_row"
  | "identical_duplicate_rows"
  | "same_day_correction"
  | "extra_payment_rows"
  | "split_two_agents"
  | "mixed_multi_row";

export type OwnerSide = {
  rows: number[];
  shape: OwnerShape;
  book_date: string;
  customer: string;
  agents: string[];
  deposit: number;
  first_deposit: number;
  binder: number;
  source: string;
};

export type CompareResult = {
  /** Job digits, or `owner-row:<n>` / `booking:<id>` when there is no readable job. */
  key: string;
  job: string | null;
  status: CompareKind | "exact";
  severity: Severity | null;
  amount_at_stake: number;
  period: "gap" | "current";
  matched_by: "job" | "alias" | "same_sale" | null;
  flags: CompareFlag[];
  owner: OwnerSide | null;
  vantage: VantageBooking | null;
  granot: GranotJob | null;
  attached: { qa: OwnerQaRow[]; auto: OwnerAutoRow[]; refunds: OwnerRefundRow[] };
};

/** Status is the first kind in this order (non-info flags before info ones). */
const STATUS_ORDER: CompareKind[] = [
  "same_sale_other_job",
  "owner_only",
  "vantage_only",
  "money",
  "refund",
  "auto_sale",
  "source",
  "agent",
  "book_date",
  "granot_status",
  "granot_only",
  "owner_data_issue",
  "customer_name",
];
const SEVERITY_RANK: Record<Severity, number> = { money: 3, check: 2, info: 1 };
/** One Owner row at or above this is a typo (e.g. a $300,000 deposit), left out of sums. */
const OUTLIER_AMOUNT = 50_000;
/** The backfill planner's same-customer window. */
const SAME_CUSTOMER_DAYS = 45;

const round = (n: number) => Math.round(n * 100) / 100;
const eq = (a: number, b: number, tolerance = 0.009) => Math.abs(a - b) <= tolerance;
const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
const norm = (v: string | undefined) => (v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const words = (v: string, min: number) =>
  v.toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter((w) => w.length >= min);
const sharesWord = (a: string, b: string, min: number) => {
  const left = words(a, min);
  return left.length > 0 && words(b, min).some((w) => left.includes(w));
};
const phoneKey = (v?: string) => (v ?? "").replace(/\D/g, "").slice(-10);
/** "Anthony  McCrory" → "anthony mccrory"; "A / B" also yields "a" and "b" (planner rule). */
const customerKeys = (v: string) =>
  [v, ...v.split(/[/&]/)].map((s) => words(s, 1).join(" ")).filter(Boolean);

type OwnerJob = { digits: string } | { issue: "no_job_number" | "two_job_numbers" };

/** Owner job cells: "P5559342", "p 5559342", the same number twice; names and two numbers are data issues. */
export function ownerJobDigits(raw: string): OwnerJob {
  const numbers = [...new Set(raw.match(/\d{5,}/g) ?? [])];
  if (numbers.length > 1) return { issue: "two_job_numbers" };
  // The extracted number first: joining a repeated "5550001 5550001" would make one 14-digit job.
  const digits = numbers[0] ?? jobNumberDigitCore(raw.toUpperCase().replace(/[^A-Z0-9]/g, ""));
  return digits ? { digits } : { issue: "no_job_number" };
}

function ownerSide(rows: OwnerBookedRow[]): OwnerSide {
  const sorted = [...rows].sort((a, b) => a.book_date.localeCompare(b.book_date) || a.row - b.row);
  const distinct = sorted.filter(
    (r, i) =>
      sorted.findIndex(
        (x) => norm(x.agent) === norm(r.agent) && x.book_date === r.book_date && eq(x.deposit, r.deposit) && eq(x.binder, r.binder),
      ) === i,
  );
  const agents = [...new Set(distinct.map((r) => norm(r.agent)))];
  let shape: OwnerShape;
  let used = distinct;
  if (distinct.length === 1) shape = sorted.length > 1 ? "identical_duplicate_rows" : "single_row";
  else if (agents.length === 1) {
    const first = distinct[0]!;
    if (distinct.every((r) => r.book_date === first.book_date && eq(r.deposit, first.deposit))) {
      shape = "same_day_correction";
      used = [sorted.at(-1)!]; // not `distinct`: the last correction may repeat an earlier row
    } else shape = "extra_payment_rows";
  } else shape = agents.length === 2 && distinct.length === 2 ? "split_two_agents" : "mixed_multi_row";
  const first = used[0]!;
  return {
    rows: sorted.map((r) => r.row),
    shape,
    book_date: first.book_date,
    customer: first.customer,
    agents: [...new Set(used.map((r) => r.agent))],
    deposit: round(used.reduce((s, r) => s + r.deposit, 0)),
    first_deposit: first.deposit,
    binder: round(used.reduce((s, r) => s + r.binder, 0)),
    source: first.source,
  };
}

function moneyFlag(o: OwnerSide, ownerRows: OwnerBookedRow[], v: VantageBooking): CompareFlag | null {
  const paid = v.total_paid ?? v.deposit;
  if (eq(paid, o.deposit) && eq(v.binder, o.binder)) return null;
  const stake = round(Math.max(Math.abs(paid - o.deposit), Math.abs(v.binder - o.binder)));
  const flag = (detail: string, severity: Severity = "money"): CompareFlag => ({
    kind: "money", detail, severity, amount_at_stake: stake, expected: "owner",
  });
  if (o.shape === "extra_payment_rows" && v.total_paid === undefined && eq(v.deposit, o.first_deposit)) return flag("extra_payment");
  if (!eq(o.deposit, o.binder) && eq(v.deposit, o.binder) && eq(v.binder, o.deposit)) return flag("swapped");
  if (stake <= 1) return flag("cents", "info");
  const [mine, theirs] = eq(paid, o.deposit) ? [v.binder, o.binder] : [paid, o.deposit];
  if (theirs > 0 && eq(mine, theirs * 2, 0.02)) return flag("double");
  if (theirs > 0 && eq(mine, theirs / 2, 0.02)) return flag("half");
  if (o.shape === "split_two_agents" && ownerRows.some((r) => eq(r.deposit, v.deposit))) return flag("split");
  return flag("other");
}

/**
 * A refund row on a job with QA Deals is a QA refund (not a booking refund) when it fits within the
 * QA charges and is not the deposit. "No refund" rows are neither.
 */
export function splitRefunds(refunds: OwnerRefundRow[], qa: OwnerQaRow[], deposit: number | undefined) {
  const qaTotal = qa.reduce((s, r) => s + r.amount, 0);
  const isQaRefund = (r: OwnerRefundRow) =>
    qaTotal > 0 && r.amount <= qaTotal + 0.009 && (deposit === undefined || !eq(r.amount, deposit));
  const live = refunds.filter((r) => !/no refund/i.test(r.status));
  return { qaRefunds: live.filter(isQaRefund), bookingRefunds: live.filter((r) => !isQaRefund(r)) };
}

/** The Refunded cell on Booked Deals says the sale was refunded, charged back or voided. */
export const markedRefunded = (row: Pick<OwnerBookedRow, "refunded">) => /refund|charge ?back|void/i.test(row.refunded ?? "");

/** Booking refunds compare against Vantage's cancellation. */
function refundFlags(
  refunds: OwnerRefundRow[],
  qa: OwnerQaRow[],
  ownerRows: OwnerBookedRow[],
  o: OwnerSide | null,
  v: VantageBooking | null,
): CompareFlag[] {
  const { qaRefunds, bookingRefunds } = splitRefunds(refunds, qa, o?.deposit ?? v?.deposit);
  const markedOnBooked = ownerRows.some(markedRefunded);
  const ownerRefund = bookingRefunds.length
    ? round(bookingRefunds.reduce((s, r) => s + r.amount, 0))
    : markedOnBooked && o && !qaRefunds.length ? o.deposit : null;
  const flags: CompareFlag[] = [];
  const add = (detail: string, severity: Severity, amount: number) =>
    flags.push({ kind: "refund", detail, severity, amount_at_stake: round(amount), expected: "owner" });
  if (qaRefunds.length) flags.push({ kind: "refund", detail: "qa_refund", severity: "info", amount_at_stake: 0 });
  if (ownerRefund !== null && o && ownerRefund < o.deposit - 0.009) add("partial", "check", o.deposit - ownerRefund);
  if (!v) return flags;
  const cancelled = v.cancellation ?? null;
  if (ownerRefund !== null && !cancelled) add("no_cancellation", "money", ownerRefund);
  else if (ownerRefund === null && cancelled) add("cancelled_owner_not_refunded", "check", cancelled.refund_amount);
  else if (ownerRefund !== null && cancelled && !eq(ownerRefund, cancelled.refund_amount)) {
    add("amount", "money", Math.abs(ownerRefund - cancelled.refund_amount));
  }
  return flags;
}

function finish(result: Omit<CompareResult, "status" | "severity" | "amount_at_stake">): CompareResult {
  const raised = result.flags.filter((f) => f.severity !== "info");
  const pool = raised.length ? raised : result.flags;
  const status = STATUS_ORDER.find((k) => pool.some((f) => f.kind === k)) ?? "exact";
  const severity = result.flags.reduce<Severity | null>(
    (worst, f) => (!worst || SEVERITY_RANK[f.severity] > SEVERITY_RANK[worst] ? f.severity : worst),
    null,
  );
  const amount = raised.reduce((max, f) => Math.max(max, f.amount_at_stake), 0);
  return { ...result, status, severity, amount_at_stake: round(amount) };
}

function groupBy<T>(items: T[], key: (item: T) => string | undefined): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k) (map.get(k) ?? map.set(k, []).get(k)!).push(item);
  }
  return map;
}

const tabDigits = (raw: string) => {
  const job = ownerJobDigits(raw);
  return "digits" in job ? job.digits : undefined;
};

export function classifyBookingCompare(
  input: { owner: OwnerWorkbookRows; vantage: VantageBooking[]; granot?: GranotJob[] },
  options: CompareOptions,
): CompareResult[] {
  const sourceKey = options.sourceKey ?? norm;
  const agentKey = options.agentKey ?? norm;
  const period = (date: string) => (date < options.currentFrom ? "gap" : "current");
  const qa = groupBy(input.owner.qa ?? [], (r) => tabDigits(r.job));
  const auto = groupBy(input.owner.auto ?? [], (r) => tabDigits(r.job));
  const refunds = groupBy(input.owner.refunds ?? [], (r) => tabDigits(r.job));
  const granot = new Map((input.granot ?? []).flatMap((g) => {
    const d = bookingJobDigits(g.job_no);
    return d ? [[d, g] as const] : [];
  }));
  const attached = (d: string) => ({ qa: qa.get(d) ?? [], auto: auto.get(d) ?? [], refunds: refunds.get(d) ?? [] });
  const results: CompareResult[] = [];

  // Owner Booked Deals rows by job; unreadable job cells and outliers become data issues.
  const ownerByJob = new Map<string, OwnerBookedRow[]>();
  const outliers = new Map<string, OwnerBookedRow[]>();
  for (const row of input.owner.booked) {
    const job = ownerJobDigits(row.job);
    if (!("digits" in job)) {
      if (row.book_date >= options.from) {
        results.push(finish({
          key: `owner-row:${row.row}`, job: null, period: period(row.book_date), matched_by: null,
          flags: [{ kind: "owner_data_issue", detail: job.issue, severity: "check", amount_at_stake: row.deposit }],
          owner: ownerSide([row]), vantage: null, granot: null, attached: { qa: [], auto: [], refunds: [] },
        }));
      }
      continue;
    }
    const bucket = row.deposit >= OUTLIER_AMOUNT || row.binder >= OUTLIER_AMOUNT ? outliers : ownerByJob;
    (bucket.get(job.digits) ?? bucket.set(job.digits, []).get(job.digits)!).push(row);
  }
  const groups = new Map<string, { rows: OwnerBookedRow[]; side: OwnerSide }>();
  for (const [digits, rows] of ownerByJob) {
    if (rows.some((r) => r.book_date >= options.from)) groups.set(digits, { rows, side: ownerSide(rows) });
  }

  // Vantage bookings: every booking is matchable; only in-scope ones are reported as Vantage-only.
  const byDigits = new Map<string, VantageBooking>();
  const byAlias = new Map<string, VantageBooking>();
  for (const b of input.vantage) {
    const d = bookingJobDigits(b.job_no);
    if (d) byDigits.set(d, b);
    for (const alias of b.job_aliases ?? []) {
      const a = bookingJobDigits(alias);
      if (a) byAlias.set(a, b);
    }
  }
  const match = new Map<string, { booking: VantageBooking; by: "job" | "alias" | "same_sale" }>();
  const claimedBy = new Map<string, string>();

  // A job whose only in-scope Owner rows are outliers: a data issue, with no amount worth comparing.
  for (const [digits, rows] of outliers) {
    if (groups.has(digits) || rows.every((r) => r.book_date < options.from)) continue;
    const booking = byDigits.get(digits) ?? null;
    if (booking) claimedBy.set(booking.id, digits);
    results.push(finish({
      key: digits, job: rows[0]!.job, period: period(rows[0]!.book_date), matched_by: booking ? "job" : null,
      flags: rows.map((r) => ({ kind: "owner_data_issue", detail: `outlier_amount_row_${r.row}`, severity: "check", amount_at_stake: 0 })),
      owner: ownerSide(rows), vantage: booking, granot: granot.get(digits) ?? null, attached: attached(digits),
    }));
  }
  for (const digits of groups.keys()) {
    const direct = byDigits.get(digits);
    const alias = direct ? undefined : byAlias.get(digits);
    const booking = direct ?? (alias && !groups.has(bookingJobDigits(alias.job_no) ?? "") ? alias : undefined);
    if (!booking || claimedBy.has(booking.id)) continue;
    match.set(digits, { booking, by: direct ? "job" : "alias" });
    claimedBy.set(booking.id, digits);
  }

  // The same sale on another job: an unmatched Owner sale and a booking on a different (or blank) job.
  const extra = new Map<string, CompareFlag[]>();
  const flagJob = (digits: string, flag: CompareFlag) => (extra.get(digits) ?? extra.set(digits, []).get(digits)!).push(flag);
  const displayJob = (b: VantageBooking) => b.job_no?.trim() || "(blank)";
  for (const [digits, { side }] of groups) {
    if (match.has(digits)) continue;
    const ownerPhone = phoneKey(granot.get(digits)?.phone);
    const candidates = input.vantage.filter((b) => {
      if (bookingJobDigits(b.job_no) === digits || b.book_date !== side.book_date) return false;
      if (!eq(b.deposit, side.deposit) && !eq(b.deposit, side.first_deposit)) return false;
      if (!sharesWord(side.customer, b.customer, 3) && !(ownerPhone && phoneKey(b.phone) === ownerPhone)) return false;
      const holder = claimedBy.get(b.id);
      if (!holder) return true;
      const held = groups.get(holder);
      return held !== undefined && !sharesWord(held.side.customer, b.customer, 2);
    });
    if (candidates.length !== 1) continue;
    const booking = candidates[0]!;
    const holder = claimedBy.get(booking.id);
    match.set(digits, { booking, by: "same_sale" });
    claimedBy.set(booking.id, digits);
    flagJob(digits, {
      kind: "same_sale_other_job",
      detail: holder ? "vantage_on_job_held_by_other_sale" : bookingJobDigits(booking.job_no) ? "vantage_on_other_job" : "vantage_job_missing",
      severity: "check", amount_at_stake: side.deposit, expected: "owner", other_job: displayJob(booking),
    });
    if (holder) {
      match.delete(holder);
      flagJob(holder, {
        kind: "same_sale_other_job", detail: "job_holds_other_sale", severity: "check",
        amount_at_stake: groups.get(holder)!.side.deposit, expected: "owner", other_job: groups.get(digits)!.rows[0]!.job,
      });
    }
  }

  // The planner's weaker check: an Owner-only sale whose customer is booked on another job nearby.
  for (const [digits, { side }] of groups) {
    if (match.has(digits) || extra.has(digits)) continue;
    const keys = customerKeys(side.customer);
    const other = input.vantage.find(
      (b) =>
        bookingJobDigits(b.job_no) !== digits &&
        customerKeys(b.customer).some((k) => keys.includes(k)) &&
        days(b.book_date, side.book_date) <= SAME_CUSTOMER_DAYS,
    );
    if (other) {
      flagJob(digits, {
        kind: "same_sale_other_job", detail: "same_customer_other_job", severity: "check",
        amount_at_stake: side.deposit, expected: "owner", other_job: displayJob(other),
      });
    }
  }

  // Owner sales: matched or Owner-only.
  for (const [digits, { rows, side }] of groups) {
    const v = match.get(digits)?.booking ?? null;
    const g = granot.get(digits) ?? null;
    const facts = attached(digits);
    const flags: CompareFlag[] = [...(extra.get(digits) ?? [])];
    for (const row of outliers.get(digits) ?? []) {
      flags.push({ kind: "owner_data_issue", detail: `outlier_amount_row_${row.row}`, severity: "info", amount_at_stake: 0 });
    }
    flags.push(...refundFlags(facts.refunds, facts.qa, rows, side, v));
    if (!v) {
      flags.push({
        kind: "owner_only", detail: period(side.book_date) === "gap" ? "gap" : "missing",
        severity: "money", amount_at_stake: side.deposit, expected: "owner",
      });
    } else {
      const money = moneyFlag(side, rows, v);
      if (money) flags.push(money);
      if (facts.auto.length) flags.push({ kind: "auto_sale", detail: "auto_deal_held_as_booking", severity: "check", amount_at_stake: v.deposit });
      const [o, mine, theirs] = [sourceKey(side.source), sourceKey(v.source), g?.source ? sourceKey(g.source) : null];
      if (theirs !== null && mine !== theirs) {
        flags.push({ kind: "source", detail: "vantage_differs_from_granot", severity: "check", amount_at_stake: v.deposit, expected: "granot" });
      } else if (theirs !== null && o && o !== theirs) {
        flags.push({ kind: "source", detail: "owner_sheet_differs", severity: "info", amount_at_stake: 0, expected: "granot" });
      } else if (theirs === null && o && o !== mine) {
        flags.push({ kind: "source", detail: "owner_differs_no_granot", severity: "check", amount_at_stake: v.deposit });
      }
      const ownerAgents = new Set(side.agents.map(agentKey));
      const ourAgents = new Set(v.agents.map(agentKey));
      if (ownerAgents.size !== ourAgents.size || [...ourAgents].some((a) => !ownerAgents.has(a))) {
        const detail = ownerAgents.has(agentKey(v.agents[0] ?? "")) ? "allocation_differs" : "primary_differs";
        flags.push({ kind: "agent", detail, severity: "check", amount_at_stake: v.deposit, expected: "owner" });
      }
      const gap = days(side.book_date, v.book_date);
      if (gap > 3) flags.push({ kind: "book_date", detail: "over_3_days", severity: "check", amount_at_stake: 0, expected: "owner" });
      else if (gap > 0) flags.push({ kind: "book_date", detail: "1_to_3_days", severity: "info", amount_at_stake: 0, expected: "owner" });
      if (side.customer && v.customer && !sharesWord(side.customer, v.customer, 2)) {
        flags.push({ kind: "customer_name", detail: "no_shared_word", severity: "info", amount_at_stake: 0 });
      }
      if (g && /cancel|releas/i.test(g.status ?? "") && !v.cancellation) {
        flags.push({ kind: "granot_status", detail: norm(g.status), severity: "check", amount_at_stake: v.deposit, expected: "granot" });
      }
    }
    results.push(finish({
      key: digits, job: rows[0]!.job, period: period(side.book_date), matched_by: match.get(digits)?.by ?? null,
      flags, owner: side, vantage: v, granot: g, attached: facts,
    }));
  }

  // Vantage-only bookings in scope.
  for (const b of input.vantage) {
    if (claimedBy.has(b.id) || b.book_date < options.from) continue;
    const digits = bookingJobDigits(b.job_no);
    const facts = digits ? attached(digits) : { qa: [], auto: [], refunds: [] };
    const earlier = digits ? ownerByJob.get(digits) : undefined;
    const detail = facts.auto.length ? "on_auto_deals" : facts.qa.length ? "on_qa_deals" : earlier?.length ? "owner_row_before_window" : "nowhere_on_owner_sheet";
    const flags: CompareFlag[] = [{ kind: "vantage_only", detail, severity: "money", amount_at_stake: b.deposit, expected: "owner" }];
    if (facts.auto.length) flags.push({ kind: "auto_sale", detail: "auto_deal_held_as_booking", severity: "check", amount_at_stake: b.deposit });
    flags.push(...refundFlags(facts.refunds, facts.qa, [], null, b));
    results.push(finish({
      key: digits ?? `booking:${b.id}`, job: b.job_no?.trim() || null, period: period(b.book_date), matched_by: null,
      flags, owner: null, vantage: b, granot: digits ? granot.get(digits) ?? null : null, attached: facts,
    }));
  }

  // Jobs only the Refunds tab or Granot knows.
  const seen = new Set(results.map((r) => r.key));
  for (const [digits, rows] of refunds) {
    if (seen.has(digits) || rows.every((r) => r.date < options.from)) continue;
    const facts = attached(digits);
    const earlier = ownerByJob.get(digits) ?? [];
    const booking = byDigits.get(digits) ?? byAlias.get(digits);
    if (booking && !claimedBy.has(booking.id)) {
      // A sale from before the window, refunded inside it: only the refund is in scope.
      const side = earlier.length ? ownerSide(earlier) : null;
      const flags = refundFlags(rows, facts.qa, earlier, side, booking);
      if (!flags.length) continue;
      seen.add(digits);
      results.push(finish({
        key: digits, job: rows[0]!.job, period: period(rows[0]!.date), matched_by: byDigits.has(digits) ? "job" : "alias",
        flags, owner: side, vantage: booking, granot: granot.get(digits) ?? null, attached: facts,
      }));
      continue;
    }
    if (earlier.length) continue; // Vantage's record starts at `from`; an older sale it never held is not a conflict.
    const { qaRefunds, bookingRefunds } = splitRefunds(rows, facts.qa, undefined);
    const flags: CompareFlag[] = [];
    if (bookingRefunds.length) {
      const amount = round(bookingRefunds.reduce((s, r) => s + r.amount, 0));
      flags.push({ kind: "refund", detail: "refund_without_sale", severity: "check", amount_at_stake: amount, expected: "owner" });
    }
    if (qaRefunds.length) flags.push({ kind: "refund", detail: "qa_refund", severity: "info", amount_at_stake: 0 });
    if (!flags.length) continue;
    seen.add(digits);
    results.push(finish({
      key: digits, job: rows[0]!.job, period: period(rows[0]!.date), matched_by: null,
      flags, owner: null, vantage: null, granot: granot.get(digits) ?? null, attached: facts,
    }));
  }
  for (const [digits, g] of granot) {
    if (seen.has(digits) || ownerByJob.has(digits) || byDigits.has(digits) || byAlias.has(digits)) continue;
    if (!/book/i.test(g.status ?? "") || !g.book_date || g.book_date < options.from) continue;
    results.push(finish({
      key: digits, job: g.job_no, period: period(g.book_date), matched_by: null,
      flags: [{ kind: "granot_only", detail: "booked_in_granot", severity: "check", amount_at_stake: 0, expected: "granot" }],
      owner: null, vantage: null, granot: g, attached: attached(digits),
    }));
  }

  const dateOf = (r: CompareResult) => r.owner?.book_date ?? r.vantage?.book_date ?? r.granot?.book_date ?? "";
  return results.sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || a.key.localeCompare(b.key));
}
