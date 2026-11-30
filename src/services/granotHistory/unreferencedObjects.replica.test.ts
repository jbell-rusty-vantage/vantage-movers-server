import assert from "node:assert/strict";
import test from "node:test";
import { ObjectId } from "mongodb";
import { archiveJobKey, encodeChains } from "./archiveCodec";
import { fakeGranotArchive, historyReplica } from "./archiveTestSupport";
import { END_OF_LIFE_STATE } from "./endOfLife";
import { verifyLiveCoverage, type ManifestEntry } from "./unreferencedObjects";

test("bulk cleanup coverage requires live serving rows, pinned generations, full recovery and unchanged bytes", async t => {
  const replica = await historyReplica(t, "unreferencedcoverage");
  if (!replica) return;
  const { client, db } = replica;
  const now = new Date("2026-11-30T12:00:00Z");
  const { store, storage } = fakeGranotArchive(() => now);
  const make = () => {
    const r = new ObjectId(), o = new ObjectId();
    return { receipt: { _id: r, payload: { n: 1 } }, observation: { _id: o, receipt_id: r, captured_at: now, identity: { normalized_job_no: "P1" } }, decisions: [{ _id: new ObjectId(), observation_id: o }] };
  };
  const chain = make(), original = await storage.store(db.databaseName, encodeChains("P1", [chain]));
  const covering = await storage.store(db.databaseName, encodeChains("P1", [chain, make()]));
  const changed = await storage.store(db.databaseName, encodeChains("P1", [{ ...chain, receipt: { ...chain.receipt, payload: { n: 2 } } }, make()]));
  const entry: ManifestEntry = { hash: original.hash, generation: original.generation, size: 1, class: "confirmed_superseded", job: "P1", covering: [covering.hash] };
  try {
    for (const scenario of ["served", "expired", "too_short", "only_end_of_life", "wrong_generation", "unpinned", "bad_count", "changed_bytes", "removed_during_read", "repointed_during_read"] as const) {
      await db.collection("granot_history_archive_chunks").deleteMany({});
      await db.collection(END_OF_LIFE_STATE).deleteMany({});
      const selected = scenario === "changed_bytes" ? changed : covering;
      const row = { _id: new ObjectId(), hash: selected.hash, generation: selected.generation, job: "P1", job_key: archiveJobKey("P1"), count: 2 };
      if (scenario === "only_end_of_life") await db.collection(END_OF_LIFE_STATE).insertOne({ hash: selected.hash });
      else await db.collection("granot_history_archive_chunks").insertOne({ ...row,
        ...(scenario === "expired" ? { expires_at: new Date(+now - 1) } : {}),
        ...(scenario === "too_short" ? { expires_at: new Date(+now + 86400_000) } : {}),
        ...(scenario === "wrong_generation" ? { generation: "999999" } : {}),
        ...(scenario === "unpinned" ? { generation: undefined } : {}),
        ...(scenario === "bad_count" ? { count: 9 } : {}),
      });
      const wrapped = Object.create(store) as typeof store;
      wrapped.readVerified = async ref => {
        const bytes = await store.readVerified(ref);
        if (ref.sha256 === selected.hash) {
          if (scenario === "removed_during_read") await db.collection("granot_history_archive_chunks").deleteOne({ _id: row._id });
          if (scenario === "repointed_during_read") await db.collection("granot_history_archive_chunks").updateOne({ _id: row._id }, { $set: { generation: "999999" } });
        }
        return bytes;
      };
      assert.equal(await verifyLiveCoverage(db, wrapped, { ...entry, covering: [selected.hash] }, () => now), scenario === "served", scenario);
    }
  } finally { await db.dropDatabase(); await client.close(); }
});
