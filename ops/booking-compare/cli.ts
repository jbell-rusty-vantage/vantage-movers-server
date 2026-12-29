/**
 * Booking Compare: operator command (docs/knowledge/services/booking-compare.md).
 *
 *   pnpm compare:booking status   --target=vantagemovers                          # read-only: switch, last run, bucket rule
 *   pnpm compare:booking dry-run  --target=vantagemovers [--sheet=<id>] [--out=f] # read-only: counts; --out saves the rows to a LOCAL file
 *   pnpm compare:booking sales    --target=vantagemovers --from=<day> [--to=<day>] # read-only: counts of the sales to finalize
 *   pnpm compare:booking records  --target=vantagemovers --from=<day> [--to=<day>] # read-only: counts of the four-way comparison
 *   pnpm compare:booking install  --target=vantagemovers                          # adds the 30-day bucket rule (a bucket change)
 *   pnpm compare:booking enable   --target=vantagemovers                          # the cron and Refresh start running
 *   pnpm compare:booking disable  --target=vantagemovers
 *   pnpm compare:booking run      --target=vantagemovers                          # one run now (same code as the cron)
 *   pnpm compare:booking enable-conflicts  --target=vantagemovers                 # each run also updates booking_conflicts
 *   pnpm compare:booking disable-conflicts --target=vantagemovers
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
import { compareBookingRecords } from "../../src/services/bookingCompare/recordComparison";
import { readSalesToFinalize } from "../../src/services/bookingCompare/salesToFinalize";
import { previewBookingConflicts } from "../../src/services/bookingCompare/conflictStore";
import { checkRecoveryPolicy, openObjectStore, readCloudStorageConfig, type LifecycleRule } from "../../src/services/cloudStorage";
import { createGoogleServiceAccountAuth } from "../../src/services/googleAuth/serviceAccount";
import { assertProductionWriterMatchesDeployment } from "../lib/production-writer-guard";
import { assertTargetMatchesDatabase } from "../lib/sales-outreach-indexes";

const MODES = ["status", "dry-run", "sales", "records", "install", "enable", "disable", "enable-conflicts", "disable-conflicts", "run"] as const;
type Mode = (typeof MODES)[number];

function parse(argv: string[]) {
  const [mode, ...rest] = argv.filter((a) => a !== "--");
  if (!MODES.includes(mode as Mode)) throw new Error(`Mode must be one of ${MODES.join(", ")}`);
  const flags: Record<string, string> = {};
  for (const arg of rest.filter((a) => a !== "--allow-schema-drift")) {
    const m = /^--(target|sheet|out|from|to)=(.+)$/.exec(arg);
    if (!m) throw new Error(`Unknown argument: ${arg}`);
    flags[m[1]!] = m[2]!;
  }
  if (!flags.target) throw new Error("--target=<database name> is required");
  if ((flags.sheet || flags.out) && mode !== "dry-run") throw new Error("--sheet and --out are for dry-run only");
  if (mode === "sales" || mode === "records" ? !flags.from : flags.from || flags.to) throw new Error("--from=<YYYY-MM-DD> [--to=...] goes with sales and records only");
  return { mode: mode as Mode, target: flags.target, sheet: flags.sheet, out: flags.out, from: flags.from ?? "", to: flags.to ?? flags.from ?? "" };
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
  if (!["status", "dry-run", "sales", "records"].includes(args.mode)) await assertProductionWriterMatchesDeployment();
  const tally = (keys: string[]) => keys.reduce<Record<string, number>>((all, key) => ({ ...all, [key]: (all[key] ?? 0) + 1 }), {});
  if (args.mode === "records") {
    const outcome = await compareBookingRecords(db, { from: args.from, to: args.to });
    if (outcome.status !== "ok") return console.log(JSON.stringify(outcome));
    const { sales, ...rest } = outcome.data;
    return console.log(JSON.stringify({
      ...rest, differences: tally(sales.flatMap((s) => s.differences.map((d) => `${d.severity}:${d.kind}:${d.detail}`))),
      master_outcomes: tally(sales.flatMap((s) => (s.master_sheets ? [s.master_sheets.outcome] : []))),
      master_problems: tally(sales.flatMap((s) => (s.master_sheets?.rows ?? []).filter((r) => r.status !== "Verified").map((r) => `${r.record}:${r.tab || r.workbook}:${r.status}:${r.problems.join("+")}`))),
    }, null, 2));
  }
  if (args.mode === "sales") {
    const outcome = await readSalesToFinalize(db, { from: args.from, to: args.to });
    if (outcome.status !== "ok") return console.log(JSON.stringify(outcome));
    const { open, filed, granot_only, undated_rows, ...rest } = outcome.data;
    return console.log(JSON.stringify({
      ...rest, filed_without_lead: filed.filter((s) => !s.has_lead).length, filed_differences: tally(filed.flatMap((s) => s.differences)),
      reasons: tally(open.flatMap((s) => s.reasons.map((r) => r.code))), notes: tally(open.flatMap((s) => s.notes.map((n) => n.code))),
      leads: tally(open.flatMap((s) => (s.lead ? [s.lead.would_link ? "would_link" : s.lead.reason!] : []))),
      granot_only: granot_only.length, undated_rows: undated_rows.count,
    }, null, 2));
  }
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
    const conflicts = await previewBookingConflicts(db, results, { run_id: "dry-run", at: new Date() });
    if (args.out) writeFileSync(args.out, JSON.stringify({ ...summary, results, conflicts }));
    out = { ...out, writes: "none", ...summary, conflicts: conflicts.counts, new_conflicts: tally(conflicts.inserts.map((c) => c.kind)),
      new_fixes: tally(conflicts.inserts.map((c) => c.suggested_fix?.action ?? "none")), ...(args.out ? { out: args.out } : {}) };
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
    const field = args.mode.endsWith("-conflicts") ? "conflicts_enabled_at" : "enabled_at";
    if (args.mode === "enable") await openObjectStore(db, BOOKING_COMPARE_NAMESPACE, { capability: "release" }); // refuses without the bucket rule
    await controls.updateOne({ _id: BOOKING_COMPARE_CONTROL_ID },
      args.mode.startsWith("enable") ? { $set: { [field]: now, updated_at: now } } : { $unset: { [field]: "" }, $set: { updated_at: now } }, { upsert: true });
    out = { ...out, control: await controls.findOne({ _id: BOOKING_COMPARE_CONTROL_ID }) };
  }
  console.log(JSON.stringify(out, null, 2));
}

main().finally(() => mongoose.disconnect()).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
