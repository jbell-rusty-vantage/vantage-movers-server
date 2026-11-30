import type { Db, Document } from "mongodb";
import { toObjectId } from "../../utils/objectId";
import { CONTENT_TYPES, retirementPackObjectName, sha256Hex, type ObjectStore } from "../cloudStorage";
import { encodePack, packHoldsExactly, type RawRow } from "../salesIntelligence/retirement/pack";

const DAY_MS = 86_400_000;
/** Owner recovery band is 60–90 days; new packs still start the configured 90-day clock. */
export const MIN_USABLE_RECOVERY_DAYS = 60;

/**
 * Persist exact BSON and the serving catalog before any destructive source change. Address by the retirement day,
 * not the source day: a retry months later must not inherit a nearly exhausted recovery clock. Same-day retries reuse
 * identical bytes. Always read the provider clock, including a newly created object, and fail closed on short coverage.
 * A recreated object can have a new generation at the same name, so refresh the catalog rather than $setOnInsert.
 */
export async function writeRetirementPack(db: Db, input: {
  store: ObjectStore; recoveryDays: number; catalog: string; rows: readonly RawRow[]; now: Date; fields: Document;
}) {
  if (!input.rows.length) throw new Error("retirement_pack_empty");
  if (!Number.isFinite(+input.now) || !Number.isInteger(input.recoveryDays) || input.recoveryDays < MIN_USABLE_RECOVERY_DAYS + 1) {
    throw new Error("retirement_pack_recovery_window_invalid");
  }
  const bytes = encodePack(input.rows), sha = sha256Hex(bytes);
  const name = retirementPackObjectName(input.store.prefix, db.databaseName, input.now.toISOString().slice(0, 10), sha);
  const stored = await input.store.put({ name, bytes, contentType: CONTENT_TYPES.pack, customTime: input.now, metadata: { rows: String(input.rows.length) } });
  if (stored.sha256 !== sha || !packHoldsExactly(stored.persisted, input.rows)) throw new Error("retirement_pack_verification_failed");
  const state = await input.store.stat(name);
  if (!state || state.generation !== stored.generation) throw new Error("retirement_pack_generation_changed");
  const started = Date.parse(state.recoveryClockStartedAt ?? "");
  if (!Number.isFinite(started)) throw new Error("retirement_pack_clock_missing");
  const expires = new Date(started + (input.recoveryDays - 1) * DAY_MS);
  if (+expires - +input.now < MIN_USABLE_RECOVERY_DAYS * DAY_MS) throw new Error("retirement_pack_recovery_window_short");
  const ids = input.rows.map((r) => r.id).sort();
  const catalogued = await db.collection(input.catalog).findOneAndUpdate({ name }, { $set: {
    ...input.fields, name, generation: stored.generation, sha256: stored.sha256, size: stored.size, rows: input.rows.length,
    first_id: toObjectId(ids[0]!), last_id: toObjectId(ids.at(-1)!), created_at: new Date(started), expires_at: expires,
  } }, { upsert: true, returnDocument: "after", writeConcern: { w: "majority" } });
  // Use the catalog the supported original-ID reader will consume, not just the put's transient result.
  if (!catalogued || catalogued.generation !== stored.generation || catalogued.sha256 !== sha || catalogued.size !== stored.size
    || !(catalogued.expires_at instanceof Date) || +catalogued.expires_at !== +expires) throw new Error("retirement_catalog_mismatch");
  const persisted = await input.store.readVerified({ name: catalogued.name, generation: catalogued.generation, sha256: catalogued.sha256, size: catalogued.size });
  if (!packHoldsExactly(persisted, input.rows)) throw new Error("retirement_catalog_verification_failed");
  return { name, packed_bytes: bytes.length };
}
