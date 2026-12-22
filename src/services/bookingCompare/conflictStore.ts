/**
 * Booking conflicts (B8a): the Mongo half. `booking_conflicts` holds one document per (subject, kind), about
 * 230 today, so reads scan it and it has no secondary index. Only the Compare run (inside its lease) and the
 * Owner's "Keep as is" write here; no booking, lead or sheet is touched.
 */
import type { Db } from "mongodb";
import type { CompareResult } from "./classify";
import {
  byStake, deriveConflicts, planConflicts, TRANSITIONS_KEPT,
  type ConflictActor, type ConflictDocument, type ConflictPlanCounts, type ConflictState, type ConflictTransition,
} from "./conflicts";

export const BOOKING_CONFLICTS_COLLECTION = "booking_conflicts";
/** Resolved and dismissed lists are history: the newest are enough. */
const HISTORY_LIMIT = 200;

const conflicts = (db: Db) => db.collection<ConflictDocument>(BOOKING_CONFLICTS_COLLECTION);

/** Read-only: what a run would change now. The operator dry run prints it. */
export async function previewBookingConflicts(db: Db, results: CompareResult[], run: { run_id: string; at: Date }) {
  return planConflicts(await conflicts(db).find({}).toArray(), deriveConflicts(results), run);
}

export async function reconcileBookingConflicts(db: Db, results: CompareResult[], run: { run_id: string; at: Date }): Promise<ConflictPlanCounts> {
  const plan = await previewBookingConflicts(db, results, run);
  const writes = [
    ...plan.inserts.map((document) => ({ insertOne: { document } })),
    // An Owner's click since the read bumped the revision: that document is left for the next run.
    ...plan.replacements.map(({ expected_revision, document: { _id, ...replacement } }) =>
      ({ replaceOne: { filter: { _id, revision: expected_revision }, replacement } })),
  ];
  if (writes.length) await conflicts(db).bulkWrite(writes, { ordered: false });
  return plan.counts;
}

export type ConflictList = {
  state: ConflictState;
  items: ConflictDocument[];
  counts: { by_state: Record<ConflictState, number>; open_by_kind: Record<string, number>; money_at_stake: number };
};

export async function listBookingConflicts(db: Db, state: ConflictState): Promise<ConflictList> {
  const [items, tally] = await Promise.all([
    state === "open"
      ? conflicts(db).find({ state }).toArray().then((rows) => rows.sort(byStake))
      : conflicts(db).find({ state }).sort({ updated_at: -1 }).limit(HISTORY_LIMIT).toArray(),
    conflicts(db).find({}).project<Pick<ConflictDocument, "state" | "kind" | "subject" | "severity" | "amount_at_stake">>({ _id: 0, state: 1, kind: 1, subject: 1, severity: 1, amount_at_stake: 1 }).toArray(),
  ]);
  const by_state: Record<ConflictState, number> = { open: 0, resolved: 0, dismissed: 0 };
  const open_by_kind: Record<string, number> = {};
  // One job can hold several money conflicts about the same dollars, so each job counts its largest once.
  const stake = new Map<string, number>();
  for (const c of tally) {
    by_state[c.state] += 1;
    if (c.state !== "open") continue;
    open_by_kind[c.kind] = (open_by_kind[c.kind] ?? 0) + 1;
    if (c.severity === "money") stake.set(c.subject, Math.max(stake.get(c.subject) ?? 0, c.amount_at_stake));
  }
  const money = [...stake.values()].reduce((sum, v) => sum + v, 0);
  return { state, items, counts: { by_state, open_by_kind, money_at_stake: Math.round(money * 100) / 100 } };
}

export type ConflictDecision = { action: "keep_as_is" | "undo_keep_as_is"; fingerprint: string; note?: string | null };
export type ConflictDecisionOutcome =
  | { status: "applied"; conflict: ConflictDocument }
  /** The facts or the state moved since the Owner's page loaded; `conflict` is what it is now. */
  | { status: "stale"; conflict: ConflictDocument }
  | { status: "not_found" };

export async function decideBookingConflict(db: Db, id: string, decision: ConflictDecision, by: ConflictActor, now = new Date()): Promise<ConflictDecisionOutcome> {
  const keep = decision.action === "keep_as_is";
  const [from, to]: [ConflictState, ConflictState] = keep ? ["open", "dismissed"] : ["dismissed", "open"];
  const transition: ConflictTransition = { at: now, from, to, reason: decision.action, by, run_id: null };
  const conflict = await conflicts(db).findOneAndUpdate(
    { _id: id, state: from, fingerprint: decision.fingerprint },
    {
      $set: {
        state: to, updated_at: now,
        dismissal: keep ? { fingerprint: decision.fingerprint, at: now, by, note: decision.note?.trim() || null } : null,
      },
      $inc: { revision: 1 },
      $push: { transitions: { $each: [transition], $slice: -TRANSITIONS_KEPT } },
    },
    { returnDocument: "after" },
  );
  if (conflict) return { status: "applied", conflict };
  const current = await conflicts(db).findOne({ _id: id });
  return current ? { status: "stale", conflict: current } : { status: "not_found" };
}
