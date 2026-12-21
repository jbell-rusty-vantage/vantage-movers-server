/**
 * Booking Compare: operator command (docs/knowledge/services/booking-compare.md).
 *
 *   pnpm compare:booking status   --target=vantagemovers                          # read-only: switch, last run, bucket rule
 *   pnpm compare:booking dry-run  --target=vantagemovers [--sheet=<id>] [--out=f] # read-only: counts; --out saves the rows to a LOCAL file
 *   pnpm compare:booking install  --target=vantagemovers                          # adds the 30-day bucket rule (a bucket change)
 *   pnpm compare:booking enable   --target=vantagemovers                          # the cron and Refresh start running
 *   pnpm compare:booking disable  --target=vantagemovers
 *   pnpm compare:booking run      --target=vantagemovers                          # one run now (same code as the cron)
 *
 * Prints one JSON summary with counts only. The `--out` file holds customer names: keep it out of every repository.
 */
import { writeFileSync } from "node:fs";
import { google } from "googleapis";
import mongoose from "mongoose";
import { getOwnerBookedDealsSheetId } from "../../src/config/domain";
import { getMongoDatabaseName } from "../../src/config/domain/runtime";
import { connectMongo } from "../../src/db";
import {
  BOOKING_COMPARE_CONTROL_COLLECTION, BOOKING_COMPARE_CONTROL_ID, BOOKING_COMPARE_NAMESPACE, computeBookingCompare,
  readBookingCompareOverview, runBookingCompare,
} from "../../src/services/bookingCompare/run";
import { checkRecoveryPolicy, openObjectStore, readCloudStorageConfig, type LifecycleRule } from "../../src/services/cloudStorage";
import { createGoogleServiceAccountAuth } from "../../src/services/googleAuth/serviceAccount";
import { assertProductionWriterMatchesDeployment } from "../lib/production-writer-guard";
import { assertTargetMatchesDatabase } from "../lib/sales-outreach-indexes";

const MODES = ["status", "dry-run", "install", "enable", "disable", "run"] as const;
type Mode = (typeof MODES)[number];

function parse(argv: string[]) {
  const [mode, ...rest] = argv.filter((a) => a !== "--");
  if (!MODES.includes(mode as Mode)) throw new Error(`Mode must be one of ${MODES.join(", ")}`);
  const flags: Record<string, string> = {};
  for (const arg of rest.filter((a) => a !== "--allow-schema-drift")) {
    const m = /^--(target|sheet|out)=(.+)$/.exec(arg);
    if (!m) throw new Error(`Unknown argument: ${arg}`);
    flags[m[1]!] = m[2]!;
  }
  if (!flags.target) throw new Error("--target=<database name> is required");
  if ((flags.sheet || flags.out) && mode !== "dry-run") throw new Error("--sheet and --out are for dry-run only");
  return { mode: mode as Mode, target: flags.target, sheet: flags.sheet, out: flags.out };
}

async function bucketRules(bucket: string, scope: "read_only" | "full_control") {
  const storage = google.storage({ version: "v1", auth: createGoogleServiceAccountAuth([`https://www.googleapis.com/auth/devstorage.${scope}`]) });
  const { data } = await storage.buckets.get({ bucket, fields: "metageneration,lifecycle" });
  return { storage, metageneration: String(data.metageneration), rules: (data.lifecycle?.rule ?? []) as LifecycleRule[] };
}

async function main() {
  const args = parse(process.argv.slice(2));
  const database = getMongoDatabaseName();
  assertTargetMatchesDatabase(args.target, database);
  await connectMongo();
  const db = mongoose.connection.db!;
  if (["install", "enable", "disable", "run"].includes(args.mode)) await assertProductionWriterMatchesDeployment();
  const config = await readCloudStorageConfig(db, BOOKING_COMPARE_NAMESPACE);
  const scope = `${config.prefix}${database}/`;
  const controls = db.collection<{ _id: string; [k: string]: unknown }>(BOOKING_COMPARE_CONTROL_COLLECTION);
  let out: Record<string, unknown> = { mode: args.mode, database };

  if (args.mode === "status") {
    const { rules } = await bucketRules(config.bucket, "read_only");
    out = { ...out, ...(await readBookingCompareOverview(db)), bucket_rule: checkRecoveryPolicy(rules, scope, config.recoveryDays) };
  } else if (args.mode === "dry-run") {
    const sheet = args.sheet ?? getOwnerBookedDealsSheetId();
    if (!sheet) throw new Error("No Owner sheet: set OWNER_BOOKED_DEALS_SHEET_ID or pass --sheet=<id>");
    const { results, ...summary } = await computeBookingCompare(sheet);
    if (args.out) writeFileSync(args.out, JSON.stringify({ ...summary, results }));
    out = { ...out, writes: "none", ...summary, ...(args.out ? { out: args.out } : {}) };
  } else if (args.mode === "install") {
    const { storage, metageneration, rules } = await bucketRules(config.bucket, "full_control");
    const covering = rules.filter((r) => r.action?.type === "Delete" && (r.condition?.matchesPrefix ?? [""]).some((p) => scope.startsWith(p) || p.startsWith(scope)));
    if (!covering.length) {
      const next = [...rules, { action: { type: "Delete" }, condition: { daysSinceCustomTime: config.recoveryDays, matchesPrefix: [scope] } }];
      await storage.buckets.patch({ bucket: config.bucket, ifMetagenerationMatch: metageneration, requestBody: { lifecycle: { rule: next } } });
    }
    const after = await bucketRules(config.bucket, "read_only");
    out = { ...out, bucket_rule: covering.length ? "present" : "added", metageneration_before: metageneration, metageneration_after: after.metageneration,
      rules_before: rules.length, rules_after: after.rules.length, rule_check: checkRecoveryPolicy(after.rules, scope, config.recoveryDays) };
  } else if (args.mode === "run") {
    out = { ...out, outcome: await runBookingCompare(db, "operator") };
  } else {
    const now = new Date();
    if (args.mode === "enable") await openObjectStore(db, BOOKING_COMPARE_NAMESPACE, { capability: "release" }); // refuses without the bucket rule
    await controls.updateOne({ _id: BOOKING_COMPARE_CONTROL_ID },
      args.mode === "enable" ? { $set: { enabled_at: now, updated_at: now } } : { $unset: { enabled_at: "" }, $set: { updated_at: now } }, { upsert: true });
    out = { ...out, control: await controls.findOne({ _id: BOOKING_COMPARE_CONTROL_ID }) };
  }
  console.log(JSON.stringify(out, null, 2));
}

main().finally(() => mongoose.disconnect()).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
