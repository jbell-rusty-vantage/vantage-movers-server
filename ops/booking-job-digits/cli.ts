/**
 * pnpm ops:booking-job-digits [-- --out plan.json]
 *   Dry run (default): read-only. Writes the plan and prints totals. Collisions must be 0 to apply.
 *
 * pnpm ops:booking-job-digits -- --apply --plan plan.json --checksum <sha256> --expected-database <name>
 *   Sets `job_digits` on exactly the plan's bookings, skipping any whose job number changed.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import mongoose from "mongoose";
import { connectMongo } from "../../src/db";
import { getMongoDatabaseName } from "../../src/config/domain";
import { BookedLead } from "../../src/models/BookedLead";
import { planJobDigitsFill, type JobDigitsPlan } from "./bookingJobDigitsFill";

const { values } = parseArgs({
  options: {
    out: { type: "string" }, apply: { type: "boolean", default: false }, plan: { type: "string" },
    checksum: { type: "string" }, "expected-database": { type: "string" },
  },
});

async function main() {
  await connectMongo();
  const database = getMongoDatabaseName();
  if (!values.apply) {
    const rows = await BookedLead.find({}).select({ job_no: 1, job_digits: 1 }).lean().exec() as unknown as Array<Record<string, unknown>>;
    const plan = planJobDigitsFill(rows.map((r) => ({
      _id: String(r._id), job_no: (r.job_no as string) ?? null, job_digits: (r.job_digits as string) ?? null,
    })), database);
    const out = values.out ?? "booking-job-digits-plan.json";
    writeFileSync(out, JSON.stringify(plan, null, 2));
    console.log(JSON.stringify({ dry_run: true, database, checksum: plan.checksum, totals: plan.totals, no_job_digits: plan.no_job_digits, collisions: plan.collisions, plan_file: out }, null, 2));
    return;
  }
  for (const flag of ["plan", "checksum", "expected-database"] as const) {
    if (!values[flag]) throw new Error(`--${flag} is required with --apply`);
  }
  const plan = JSON.parse(readFileSync(values.plan!, "utf8")) as JobDigitsPlan;
  const actual = createHash("sha256").update(JSON.stringify(plan.items)).digest("hex");
  if (actual !== plan.checksum || plan.checksum !== values.checksum) throw new Error("Plan checksum does not match");
  if (plan.database !== database || database !== values["expected-database"]) {
    throw new Error(`Database mismatch: connected to ${database}, plan ${plan.database}, expected ${values["expected-database"]}`);
  }
  if (plan.collisions.length) throw new Error(`Plan has ${plan.collisions.length} job-digits collisions; resolve them first`);
  const result = { filled: 0, skipped: [] as Array<{ booking_id: string; reason: string }> };
  for (const item of plan.items) {
    const update = await BookedLead.updateOne({ _id: item.booking_id, job_no: item.job_no }, { $set: { job_digits: item.job_digits } }).exec();
    if (update.modifiedCount === 1) result.filled++;
    else result.skipped.push({ booking_id: item.booking_id, reason: update.matchedCount ? "already filled" : "job number changed since the plan" });
  }
  console.log(JSON.stringify({ applied: true, database, ...result, skipped_count: result.skipped.length }, null, 2));
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => mongoose.disconnect().catch(() => undefined));
