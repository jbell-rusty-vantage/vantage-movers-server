/**
 * Booking conflicts (bookings restructure B8a): the pure half. `deriveConflicts` turns one Compare result
 * into conflicts, at most one per (subject, kind); `planConflicts` decides what each run opens, refreshes,
 * reopens and resolves. No Mongo, no clock. `conflictStore.ts` reads and writes.
 *
 * State rules:
 *   - open      a difference nobody has decided. It resolves by itself when a run no longer finds it.
 *   - dismissed the Owner chose "Keep as is" for these exact facts. It reopens only when the facts change.
 *   - resolved  the sides agree now. If the same facts come back, an earlier "Keep as is" still holds.
 *
 * The fingerprint covers only the facts of that kind, so correcting a job's agent never reopens a
 * dismissed source difference on the same job.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CompareFlag, CompareKind, CompareResult, Severity } from "./classify";

export type ConflictState = "open" | "resolved" | "dismissed";
export const CONFLICT_STATES = ["open", "resolved", "dismissed"] as const satisfies readonly ConflictState[];

/** Prefills an existing Admin workflow; nothing here writes. */
export type SuggestedFix = {
  action: "file_booking" | "change_job_number" | "update_amounts" | "apply_source" | "update_agents" | "update_book_date" | "record_cancellation" | "update_refund";
  label: string;
  payload: Record<string, unknown>;
};

export type ConflictSides = {
  owner: {
    rows: number[]; customer: string; book_date: string; agents: string[]; deposit: number; binder: number; source: string; shape: string;
  } | null;
  /** The Owner's Refunds rows for the job. */
  owner_refunds: Array<{ row: number; date: string; amount: number; status: string }>;
  vantage: {
    booking_id: string; job: string | null; customer: string; book_date: string; agents: string[]; deposit: number; binder: number;
    total_paid: number | null; source: string; cancellation: { date: string; refund_amount: number } | null;
  } | null;
  granot: { job: string; status: string | null; book_date: string | null; source: string | null; rep: string | null; customer: string | null } | null;
};

export type ConflictFacts = {
  /** `<subject>:<kind>` */
  _id: string;
  /** The job digits, `booking:<id>` when Vantage has no job, or `owner-row:<n>` when the Owner's cell has none. */
  subject: string;
  kind: CompareKind;
  job: string | null;
  details: string[];
  severity: Severity;
  amount_at_stake: number;
  period: "gap" | "current";
  other_job: string | null;
  sides: ConflictSides;
  suggested_fix: SuggestedFix | null;
  fingerprint: string;
};

export type ConflictActor = { id: string; label: string };
export type ConflictTransition = {
  at: Date; from: ConflictState | null; to: ConflictState;
  reason: "found" | "found_again" | "facts_changed" | "cleared" | "same_as_dismissed" | "keep_as_is" | "undo_keep_as_is";
  by: ConflictActor | null; run_id: string | null;
};
export type ConflictDocument = ConflictFacts & {
  state: ConflictState;
  /** Compare-and-swap guard between a run and an Owner's click. */
  revision: number;
  opened_at: Date;
  updated_at: Date;
  /** Kept after the conflict resolves, so the same facts coming back do not ask the Owner twice. */
  dismissal: { fingerprint: string; at: Date; by: ConflictActor; note: string | null } | null;
  resolution: { outcome: "cleared"; at: Date; run_id: string } | null;
  /** The last few state changes, newest last. */
  transitions: ConflictTransition[];
};

export const TRANSITIONS_KEPT = 5;

const SEVERITY_RANK: Record<Severity, number> = { money: 3, check: 2, info: 1 };
const text = (v: string | null | undefined) => (v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const names = (v: string[] | undefined) => (v ?? []).map(text).sort();

export function sidesOf(r: CompareResult): ConflictSides {
  const { owner: o, vantage: v, granot: g } = r;
  return {
    owner: o && { rows: o.rows, customer: o.customer, book_date: o.book_date, agents: o.agents, deposit: o.deposit, binder: o.binder, source: o.source, shape: o.shape },
    owner_refunds: r.attached.refunds.map(({ row, date, amount, status }) => ({ row, date, amount, status })),
    vantage: v && {
      booking_id: v.id, job: v.job_no?.trim() || null, customer: v.customer, book_date: v.book_date, agents: v.agents, deposit: v.deposit, binder: v.binder,
      total_paid: v.total_paid ?? null, source: v.source, cancellation: v.cancellation ?? null,
    },
    granot: g && { job: g.job_no, status: g.status ?? null, book_date: g.book_date ?? null, source: g.source ?? null, rep: g.rep ?? null, customer: g.customer ?? null },
  };
}

/** Only what makes this kind of conflict. Sheet row numbers stay out: a row inserted above would change them. */
function factsOf(kind: CompareKind, details: string[], s: ConflictSides, otherJob: string | null): unknown {
  const { owner: o, vantage: v, granot: g } = s;
  const ownerSale = o && [o.book_date, o.deposit, o.binder, text(o.customer)];
  const booking = v && [v.booking_id, v.book_date, v.deposit, v.binder];
  switch (kind) {
    case "money": return [o && [o.deposit, o.binder], v && [v.deposit, v.binder, v.total_paid]];
    case "source": return [text(o?.source), text(v?.source), text(g?.source)];
    case "agent": return [names(o?.agents), names(v?.agents)];
    case "book_date": return [o?.book_date, v?.book_date];
    case "customer_name": return [text(o?.customer), text(v?.customer)];
    case "refund": return [
      [...details].sort(), o?.deposit ?? null, v && [v.booking_id, v.cancellation?.refund_amount ?? null],
      s.owner_refunds.map((r) => [r.date, r.amount, text(r.status)]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    ];
    case "granot_status": return [text(g?.status), v?.booking_id];
    case "granot_only": return [g?.book_date, text(g?.source)];
    case "owner_only": return ownerSale;
    case "vantage_only": return [details, booking];
    case "auto_sale": return booking;
    case "same_sale_other_job": return [details, otherJob, ownerSale, v?.booking_id ?? null];
    case "owner_data_issue": return [details.map((d) => d.replace(/_row_\d+$/, "")).sort(), ownerSale];
  }
}

/** The Owner types "P5550001 P5550001" or "p 5550001": one clean number for the form. */
export const cleanJob = (job: string | null) => job?.toUpperCase().match(/P?\s*\d{5,}/)?.[0].replace(/\s+/g, "") ?? job;

/** Deposit = first payment (D1). A two-agent split is one payment on two rows; mixed rows need a person. */
const firstPayment = (o: NonNullable<CompareResult["owner"]>) =>
  o.shape === "extra_payment_rows" ? o.first_deposit : o.shape === "mixed_multi_row" ? null : o.deposit;

function suggestedFix(kind: CompareKind, details: string[], r: CompareResult): SuggestedFix | null {
  const { owner: o, vantage: v, granot: g } = r;
  const has = (d: string) => details.includes(d);
  const booking = v ? { booking_id: v.id } : {};
  switch (kind) {
    case "owner_only":
      // A job on Auto Deals is an Auto sale, never a booking.
      return o && !r.attached.auto.length && { action: "file_booking", label: "File booking", payload: { job_no: cleanJob(r.job), customer: o.customer, book_date: o.book_date, deposit_amount: firstPayment(o), agents: o.agents, source: g?.source ?? o.source } } || null;
    case "granot_only":
      return g && { action: "file_booking", label: "File booking", payload: { job_no: g.job_no, customer: g.customer ?? null, book_date: g.book_date ?? null, source: g.source ?? null } };
    case "same_sale_other_job":
      // Only when Vantage's booking is this very sale; "same customer" is a hint, not a match.
      return v ? { action: "change_job_number", label: "Change job number", payload: { ...booking, job_no: cleanJob(r.job) } } : null;
    case "money":
      // Deposit = first payment (D1). Several payments need the ledger (B9), so their sum is never offered as the deposit.
      return o && v && (o.shape === "single_row" || o.shape === "identical_duplicate_rows" || o.shape === "same_day_correction" || o.shape === "split_two_agents")
        ? { action: "update_amounts", label: "Use Owner's amounts", payload: { ...booking, deposit_amount: o.deposit, total_binder_amount: o.binder } }
        : null;
    case "source":
      return v && g?.source && has("vantage_differs_from_granot")
        ? { action: "apply_source", label: "Use Granot source", payload: { ...booking, source_label: g.source } } : null;
    case "agent":
      return o && v ? { action: "update_agents", label: "Use Owner's agents", payload: { ...booking, agents: o.agents } } : null;
    case "book_date":
      return o && v ? { action: "update_book_date", label: "Use Owner's date", payload: { ...booking, book_date: o.book_date } } : null;
    case "refund": {
      // A partial refund is an open question for the Owner, so it offers nothing.
      if (!v || has("partial")) return null;
      const rows = r.attached.refunds.filter((row) => !/no refund/i.test(row.status));
      const last = rows.at(-1);
      // Marked refunded on Booked Deals with no Refunds row: the classifier takes the whole deposit, so this does too.
      const refunded = rows.length ? Math.round(rows.reduce((sum, row) => sum + row.amount, 0) * 100) / 100 : o?.deposit ?? null;
      if (has("no_cancellation")) {
        return { action: "record_cancellation", label: "Record cancellation", payload: { ...booking, cancel_date: last?.date || null, refund_amount: has("qa_refund") ? null : refunded } };
      }
      return has("amount") && !has("qa_refund") ? { action: "update_refund", label: "Use Owner's refund", payload: { ...booking, refund_amount: refunded } } : null;
    }
    case "granot_status":
      return v && { action: "record_cancellation", label: "Record cancellation", payload: { ...booking, cancel_date: null, refund_amount: null } };
    default:
      return null;
  }
}

/** A stronger kind that already says the same thing about the job; the weaker one is folded into it. */
const FOLDED: Array<[weaker: CompareKind, into: CompareKind]> = [["owner_only", "same_sale_other_job"], ["vantage_only", "auto_sale"]];

export function deriveConflicts(results: CompareResult[]): ConflictFacts[] {
  const out = new Map<string, ConflictFacts>();
  for (const r of results) {
    const byKind = new Map<CompareKind, CompareFlag[]>();
    for (const flag of r.flags) {
      if (flag.kind === "book_date" && flag.detail === "1_to_3_days") continue; // approved: only more than 3 days apart
      (byKind.get(flag.kind) ?? byKind.set(flag.kind, []).get(flag.kind)!).push(flag);
    }
    const weight = new Map([...byKind].map(([kind, flags]) => [kind, [...flags]]));
    for (const [weaker, into] of FOLDED) {
      if (!byKind.has(weaker) || !byKind.has(into)) continue;
      weight.get(into)!.push(...byKind.get(weaker)!);
      byKind.delete(weaker);
    }
    const sides = sidesOf(r);
    for (const [kind, flags] of byKind) {
      const all = weight.get(kind)!;
      const details = flags.map((f) => f.detail);
      const otherJob = flags.find((f) => f.other_job)?.other_job ?? null;
      const facts: ConflictFacts = {
        _id: `${r.key}:${kind}`, subject: r.key, kind, job: r.job, details,
        severity: all.reduce<Severity>((worst, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[worst] ? f.severity : worst), "info"),
        amount_at_stake: Math.max(...all.map((f) => f.amount_at_stake)),
        period: r.period, other_job: otherJob, sides, suggested_fix: suggestedFix(kind, details, r),
        fingerprint: createHash("sha256").update(JSON.stringify([kind, factsOf(kind, details, sides, otherJob)])).digest("hex"),
      };
      // JSON round trip: the shape Mongo hands back, without undefined. Two results on one job keep the larger conflict.
      const twin = out.get(facts._id);
      if (!twin || byStake(facts, twin) < 0) out.set(facts._id, JSON.parse(JSON.stringify(facts)) as ConflictFacts);
    }
  }
  return [...out.values()];
}

export type ConflictPlanCounts = { found: number; opened: number; reopened: number; resolved: number; refreshed: number; unchanged: number; open: number; dismissed: number };
export type ConflictPlan = {
  inserts: ConflictDocument[];
  /** Full replacements, each guarded by the revision that was read. */
  replacements: Array<{ expected_revision: number; document: ConflictDocument }>;
  counts: ConflictPlanCounts;
};

export function planConflicts(existing: ConflictDocument[], found: ConflictFacts[], run: { run_id: string; at: Date }): ConflictPlan {
  const plan: ConflictPlan = { inserts: [], replacements: [], counts: { found: found.length, opened: 0, reopened: 0, resolved: 0, refreshed: 0, unchanged: 0, open: 0, dismissed: 0 } };
  const { counts } = plan;
  const stored = new Map(existing.map((d) => [d._id, d]));
  const step = (from: ConflictState | null, to: ConflictState, reason: ConflictTransition["reason"]): ConflictTransition =>
    ({ at: run.at, from, to, reason, by: null, run_id: run.run_id });
  const replace = (before: ConflictDocument, change: Partial<ConflictDocument>, transition?: ConflictTransition) => {
    plan.replacements.push({
      expected_revision: before.revision,
      document: {
        ...before, ...change, revision: before.revision + 1, updated_at: run.at,
        transitions: transition ? [...before.transitions, transition].slice(-TRANSITIONS_KEPT) : before.transitions,
      },
    });
  };

  for (const facts of found) {
    const before = stored.get(facts._id);
    stored.delete(facts._id);
    if (!before) {
      counts.opened += 1;
      counts.open += 1;
      plan.inserts.push({
        ...facts, state: "open", revision: 1, opened_at: run.at, updated_at: run.at, dismissal: null, resolution: null, transitions: [step(null, "open", "found")],
      });
      continue;
    }
    const state: ConflictState = before.dismissal?.fingerprint === facts.fingerprint ? "dismissed" : "open";
    counts[state] += 1;
    if (state !== before.state) {
      if (state === "open") counts.reopened += 1;
      else counts.refreshed += 1;
      const reason = state === "dismissed" ? "same_as_dismissed" : before.state === "dismissed" ? "facts_changed" : "found_again";
      replace(before, {
        ...facts, state, resolution: null,
        ...(state === "open" ? { opened_at: run.at, dismissal: null } : {}),
      }, step(before.state, state, reason));
    } else if (Object.entries(facts).some(([key, value]) => !isDeepStrictEqual(before[key as keyof ConflictFacts], value))) {
      counts.refreshed += 1;
      replace(before, facts);
    } else counts.unchanged += 1;
  }
  for (const before of stored.values()) {
    if (before.state === "resolved") continue;
    counts.resolved += 1;
    replace(before, { state: "resolved", resolution: { outcome: "cleared", at: run.at, run_id: run.run_id } }, step(before.state, "resolved", "cleared"));
  }
  return plan;
}

/** Worst first: money, then checks, then notes; the largest amount first inside each. */
export const byStake = (a: Pick<ConflictFacts, "severity" | "amount_at_stake" | "_id">, b: Pick<ConflictFacts, "severity" | "amount_at_stake" | "_id">) =>
  SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.amount_at_stake - a.amount_at_stake || a._id.localeCompare(b._id);
