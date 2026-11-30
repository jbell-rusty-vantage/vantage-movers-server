import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { assertClearance, parseArguments } from "../granot-unreferenced-objects";

test("bulk operator requires bounded, inventory-bound clearance and never misparses a spaced limit", () => {
  const common = ["apply", "manifest.json", "--target=vantagemovers", "--clearance=clearance.json"];
  for (const limit of [["--limit=1"], ["--limit", "1"]]) assert.equal(parseArguments([...common, ...limit]).limit, 1);
  for (const suffix of [["--limit"], ["--limit=0"], ["--limit=1", "--limit=2"], ["--unknown=1"], ["extra.json"]])
    assert.throws(() => parseArguments([...common, ...suffix]));
  const now = new Date("2026-11-30T12:00:00Z");
  const c = { schema: "granot-unreferenced-clearance-v1", database: "vantagemovers", manifest_sha256: "a".repeat(64),
    operator: "test", checked_at: now.toISOString(), valid_until: new Date(+now + 20 * 60_000).toISOString(),
    evidence: { external_writers_idle: "process inventory", long_lived_readers_clear: "reader drain", backup_restore_verified: "isolated restore evidence", rollback_clear: "rollback obligations reviewed" } };
  assert.doesNotThrow(() => assertClearance(c, "vantagemovers", "a".repeat(64), now));
  for (const bad of [{ ...c, evidence: {} }, { ...c, database: "wrong" }, { ...c, manifest_sha256: "wrong" }, { ...c, valid_until: now.toISOString() }, { ...c, checked_at: new Date(+now + 1).toISOString() }])
    assert.throws(() => assertClearance(bad, "vantagemovers", "a".repeat(64), now));
  // Exercise the real CLI before any Mongo connection or provider capability opens.
  const run = spawnSync(process.execPath, ["--import", "tsx", "ops/granot-unreferenced-objects.ts", "apply", "manifest.json", "--target=vantagemovers", "--limit", "1"], { encoding: "utf8", env: { ...process.env, MONGO_URI: "invalid" } });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Apply requires --clearance/);
});
