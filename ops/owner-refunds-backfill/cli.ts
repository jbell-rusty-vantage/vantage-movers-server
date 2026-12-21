/**
 * pnpm ops:owner-refunds-backfill -- --csv <refunds-to-cancellations.csv> [--tiers A1_strong] [--out plan.json]
 *   Dry run (default): read-only. Prints totals and writes the plan JSON.
 *
 * pnpm ops:owner-refunds-backfill -- --apply --plan plan.json --checksum <sha256>
 *     --expected-database <name> --actor-id <owner user id> --actor-label <name>
 *   Applies only the approved create items of that exact plan.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import mongoose from "mongoose";
import { connectMongo } from "../../src/db";
import { getMongoDatabaseName } from "../../src/config/domain";
import { BookedLead } from "../../src/models/BookedLead";
import { runExistingCreateCancellation } from "../../src/services/domainCommands/existingWrites";
import {
  applyOwnerRefundsBackfill, planOwnerRefundsBackfill, type BookingSnapshot, type RefundsDependencies, type RefundsPlan,
} from "./ownerRefundsBackfill";

const deps: RefundsDependencies = {
  connect: connectMongo,
  database: getMongoDatabaseName,
  loadBooking: async (id) => {
    const b = await BookedLead.findById(id).select({ job_no: 1, normalized_job_no: 1, deposit_amount: 1, cancelled: 1, domain_revision: 1 }).lean().exec();
    if (!b) return null;
    const row = b as unknown as Record<string, unknown>;
    return {
      _id: String(row._id), job_no: (row.job_no as string) ?? null, normalized_job_no: (row.normalized_job_no as string) ?? null,
      deposit_amount: typeof row.deposit_amount === "number" ? row.deposit_amount : null,
      cancelled: row.cancelled ? String(row.cancelled) : null, domain_revision: Number(row.domain_revision ?? 0),
    } satisfies BookingSnapshot;
  },
  createCancellation: (input) => runExistingCreateCancellation(input),
};

const { values } = parseArgs({
  options: {
    csv: { type: "string" }, tiers: { type: "string" }, out: { type: "string" },
    apply: { type: "boolean", default: false }, plan: { type: "string" }, checksum: { type: "string" },
    "expected-database": { type: "string" }, "actor-id": { type: "string" }, "actor-label": { type: "string" },
  },
});

async function main() {
  if (!values.apply) {
    if (!values.csv) throw new Error("--csv is required for the dry run");
    const plan = await planOwnerRefundsBackfill({
      csvText: readFileSync(values.csv, "utf8"),
      tiers: values.tiers?.split(",").map((t) => t.trim()).filter(Boolean),
    }, deps);
    const out = values.out ?? "owner-refunds-plan.json";
    writeFileSync(out, JSON.stringify(plan, null, 2));
    console.log(JSON.stringify({ dry_run: true, database: plan.database, checksum: plan.checksum, totals: plan.totals, plan_file: out }, null, 2));
    return;
  }
  for (const flag of ["plan", "checksum", "expected-database", "actor-id", "actor-label"] as const) {
    if (!values[flag]) throw new Error(`--${flag} is required with --apply`);
  }
  const plan = JSON.parse(readFileSync(values.plan!, "utf8")) as RefundsPlan;
  const result = await applyOwnerRefundsBackfill(plan, {
    checksum: values.checksum!,
    expectedDatabase: values["expected-database"]!,
    actor: {
      actor_type: "owner", actor_role: "owner", actor_id: values["actor-id"]!, actor_label: values["actor-label"]!,
      request_id: `owner-refunds-backfill:${randomUUID()}`, origin: "vantage_admin",
    },
  }, deps);
  console.log(JSON.stringify({ applied: true, ...result, counts: { created: result.created.length, skipped: result.skipped.length, failed: result.failed.length } }, null, 2));
  if (result.failed.length) process.exitCode = 1;
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => mongoose.disconnect().catch(() => undefined));
