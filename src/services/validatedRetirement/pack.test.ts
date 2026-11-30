import assert from "node:assert/strict";
import test from "node:test";
import type { Db, Document } from "mongodb";
import { CLOUD_STORAGE_NAMESPACES, createFakeObjectStore, type ObjectStore } from "../cloudStorage";
import { bson } from "../salesIntelligence/retirement/pack";
import { toObjectId } from "../../utils/objectId";
import { writeRetirementPack } from "./pack";

const now = new Date("2026-11-30T12:00:00Z"), day = 86_400_000;
const raw = Buffer.from(bson.serialize({ _id: toObjectId("a".repeat(24)), value: "exact evidence" }));
const rows = [{ id: "a".repeat(24), raw }];

// One safety invariant across the two gated namespaces, not a second mock of their business predicates.
test("retirement publishes a live exact-generation catalog with usable recovery before source mutation", async () => {
  for (const namespace of ["domain-records-retirement", "daily-operations-events"] as const) {
    for (const scenario of ["fresh", "aged retry", "stale generation", "short clock", "missing clock", "changed generation", "bad catalog"] as const) {
      const def = CLOUD_STORAGE_NAMESPACES[namespace];
      const { store, bucket } = createFakeObjectStore({ prefix: def.prefix, reuse: def.reuse, sealedNames: def.sealedNames });
      const catalog = new Map<string, Document>();
      let writes = 0;
      const db = { databaseName: "testvantagemovers_packproof", collection: () => ({
        findOneAndUpdate: async ({ name }: { name: string }, update: { $set: Document }) => {
          writes++;
          const row = { ...catalog.get(name), ...update.$set };
          catalog.set(name, row);
          return scenario === "bad catalog" ? { ...row, generation: "stale" } : row;
        },
      }) } as unknown as Db;
      const input = { store, catalog: "packs", rows, now, recoveryDays: 90, fields: { kind: "fixture" } };
      if (scenario === "aged retry") {
        const previous = await writeRetirementPack(db, { ...input, now: new Date(+now - 89 * day) });
        const current = await writeRetirementPack(db, input);
        assert.notEqual(current.name, previous.name, `${namespace}: old recovery clock is not reused`);
        assert.ok(+catalog.get(current.name)!.expires_at >= +now + 88 * day);
        continue;
      }
      if (scenario === "stale generation") {
        const previous = await writeRetirementPack(db, input);
        const object = await bucket.stat(previous.name);
        await bucket.remove(previous.name, { generation: object!.generation, metageneration: object!.metageneration });
        const current = await writeRetirementPack(db, input);
        assert.notEqual(catalog.get(current.name)!.generation, object!.generation);
        assert.equal(catalog.get(current.name)!.generation, (await store.stat(current.name))!.generation);
        continue;
      }
      let checked: ObjectStore = store;
      if (scenario === "short clock") checked = { ...store, put: (p) => store.put({ ...p, customTime: new Date(+now - 89 * day) }) };
      if (scenario === "missing clock") checked = { ...store, stat: async (...args) => ({ ...(await store.stat(...args))!, recoveryClockStartedAt: undefined }) };
      if (scenario === "changed generation") checked = { ...store, stat: async (...args) => ({ ...(await store.stat(...args))!, generation: "other" }) };
      if (scenario === "fresh") {
        const result = await writeRetirementPack(db, input);
        assert.ok((await store.readVerified(catalog.get(result.name) as never)).length);
        assert.equal(writes, 1);
      } else {
        await assert.rejects(writeRetirementPack(db, { ...input, store: checked }), /retirement_(pack|catalog)_/);
        assert.equal(writes, scenario === "bad catalog" ? 1 : 0, scenario);
      }
    }
  }
});
