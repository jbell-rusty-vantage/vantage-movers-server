/**
 * pnpm ops:booking-source-stamp [-- --out plan.json]
 *   Dry run (default): read-only. Writes the plan JSON and prints totals.
 *
 * pnpm ops:booking-source-stamp -- --apply --plan plan.json --checksum <sha256> --expected-database <name>
 *   Stamps `source_granularity` on exactly the plan's bookings (skips any whose revision changed)
 *   and queues one Master Booked row update per booking.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import mongoose from "mongoose";
import { connectMongo } from "../../src/db";
import { getMongoDatabaseName } from "../../src/config/domain";
import { BookedLead } from "../../src/models/BookedLead";
import { getCallLeadModel } from "../../src/models/CallLead";
import { getFormLeadModel } from "../../src/models/FormLead";
import { getGranotBookingReconciliationCaseModel } from "../../src/models/GranotBookingReconciliationCase";
import { getGranotRecordLinkModel } from "../../src/models/GranotRecordLink";
import { getLeadSourceGranularityModel } from "../../src/models/LeadSourceGranularity";
import { enqueueSheetSyncJob } from "../../src/services/sheetSync/sheetSyncOutbox.service";
import { checksumItems, planBookingSourceStamp, type BookingInput, type Granularity, type StampPlan } from "./bookingSourceStamp";

const { values } = parseArgs({
  options: {
    out: { type: "string" }, apply: { type: "boolean", default: false }, plan: { type: "string" },
    checksum: { type: "string" }, "expected-database": { type: "string" },
  },
});

const str = (v: unknown) => (v == null ? null : String(v));

async function loadInputs(): Promise<{ bookings: BookingInput[]; granularities: Map<string, Granularity> }> {
  const granularityRows = await getLeadSourceGranularityModel().find({}).select({ granularity_key: 1, crm_label: 1, source_company: 1 }).lean().exec();
  const granularities = new Map<string, Granularity>(granularityRows.map((g) => [String(g._id), {
    id: String(g._id), key: String(g.granularity_key), label: String(g.crm_label), company_id: String(g.source_company),
  }]));

  const rows = await BookedLead.find({}).select({
    job_no: 1, normalized_job_no: 1, source: 1, lead_model: 1, lead_ref: 1, local: 1, is_referral_booking: 1,
    domain_revision: 1, source_granularity: 1, employee_source_snapshot: 1,
  }).lean().exec() as unknown as Array<Record<string, any>>;

  // Granot's granularity per job: the latest booking case's reviewed scope, else the active Record Link.
  const jobs = [...new Set(rows.map((r) => r.normalized_job_no).filter(Boolean))];
  const caseScope = new Map<string, string>();
  const cases = await getGranotBookingReconciliationCaseModel().find({
    normalized_job_no: { $in: jobs }, "source_scope.source_granularity_id": { $exists: true },
  }).select({ normalized_job_no: 1, source_scope: 1, opened_at: 1 }).sort({ opened_at: 1 }).lean().exec();
  for (const c of cases) caseScope.set(c.normalized_job_no, String(c.source_scope!.source_granularity_id));
  const links = await getGranotRecordLinkModel().find({
    provider: "granot", state: "active", normalized_job_no: { $in: jobs }, "source_scope.source_granularity_id": { $exists: true },
  }).select({ normalized_job_no: 1, source_scope: 1 }).lean().exec();
  const linkScope = new Map(links.map((l) => [l.normalized_job_no, String(l.source_scope!.source_granularity_id)]));

  const leadIds = (model: string) => rows.filter((r) => r.lead_model === model && r.lead_ref).map((r) => r.lead_ref);
  const [forms, calls] = await Promise.all([
    getFormLeadModel().find({ _id: { $in: leadIds("FormLead") } }).select({ source_granularity_id: 1 }).lean().exec(),
    getCallLeadModel().find({ _id: { $in: leadIds("CallLead") } }).select({ source_granularity_id: 1 }).lean().exec(),
  ]);
  const leadGranularity = new Map<string, string>(
    [...forms, ...calls].filter((l: any) => l.source_granularity_id).map((l: any) => [String(l._id), String(l.source_granularity_id)]),
  );

  const bookings: BookingInput[] = rows.map((r) => ({
    _id: String(r._id),
    job_no: str(r.job_no),
    normalized_job_no: str(r.normalized_job_no),
    source: String(r.source ?? ""),
    lead_model: r.lead_model ?? null,
    local: str(r.local),
    is_referral_booking: r.is_referral_booking === true,
    domain_revision: Number(r.domain_revision ?? 0),
    has_stamp: Boolean(r.source_granularity?.label),
    employee_granularity_id: str(r.employee_source_snapshot?.source_granularity_id),
    employee_label: str(r.employee_source_snapshot?.crm_source_label_snapshot),
    lead_granularity_id: r.lead_ref ? leadGranularity.get(String(r.lead_ref)) ?? null : null,
    granot_granularity_id: r.normalized_job_no
      ? caseScope.get(r.normalized_job_no) ?? linkScope.get(r.normalized_job_no) ?? null
      : null,
  }));
  return { bookings, granularities };
}

async function main() {
  await connectMongo();
  const database = getMongoDatabaseName();
  if (!values.apply) {
    const { bookings, granularities } = await loadInputs();
    const plan = planBookingSourceStamp(bookings, granularities, database);
    const out = values.out ?? "booking-source-stamp-plan.json";
    writeFileSync(out, JSON.stringify(plan, null, 2));
    const labels: Record<string, number> = {};
    for (const i of plan.items) labels[i.label] = (labels[i.label] ?? 0) + 1;
    console.log(JSON.stringify({ dry_run: true, database, checksum: plan.checksum, totals: plan.totals, labels, plan_file: out }, null, 2));
    return;
  }
  for (const flag of ["plan", "checksum", "expected-database"] as const) {
    if (!values[flag]) throw new Error(`--${flag} is required with --apply`);
  }
  const plan = JSON.parse(readFileSync(values.plan!, "utf8")) as StampPlan;
  if (checksumItems(plan.items) !== plan.checksum || plan.checksum !== values.checksum) throw new Error("Plan checksum does not match");
  if (plan.database !== database || database !== values["expected-database"]) {
    throw new Error(`Database mismatch: connected to ${database}, plan ${plan.database}, expected ${values["expected-database"]}`);
  }
  const now = new Date();
  const result = { stamped: 0, queued: 0, skipped: [] as Array<{ booking_id: string; reason: string }> };
  for (const item of plan.items) {
    const update = await BookedLead.updateOne(
      { _id: item.booking_id, domain_revision: item.expected_revision, "source_granularity.label": { $exists: false } },
      { $set: { source_granularity: {
        ...(item.granularity_id ? { granularity_id: item.granularity_id, granularity_key: item.granularity_key } : {}),
        ...(item.lead_source_company ? { lead_source_company: item.lead_source_company } : {}),
        label: item.label, basis: item.basis, resolved_at: now,
      } } },
    ).exec();
    if (update.modifiedCount !== 1) { result.skipped.push({ booking_id: item.booking_id, reason: "changed since the plan" }); continue; }
    result.stamped++;
    await enqueueSheetSyncJob({ resource: "booked_lead", operation: "booking_source_stamp", bookingId: item.booking_id }, { createdBy: "script" });
    result.queued++;
  }
  console.log(JSON.stringify({ applied: true, database, ...result, skipped_count: result.skipped.length }, null, 2));
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => mongoose.disconnect().catch(() => undefined));
