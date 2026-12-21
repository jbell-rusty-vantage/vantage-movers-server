/**
 * pnpm ops:owner-bookings-backfill -- --owner owner.json [--from 2026-04-30] [--to 2026-08-31]
 *     [--owner-sheet <sheet id>] [--out-dir outputs/owner-bookings-backfill]
 *   Dry run (default): read-only. Writes plan.json and plan-review.csv, prints totals and batch checksums.
 *
 * pnpm ops:owner-bookings-backfill -- --apply --plan plan.json --checksum <plan sha256> --batch <n>
 *     --batch-checksum <sha256> --approvals plan-review.csv --expected-database <name>
 *     --actor-id <owner user id> --actor-label <name>
 *   Applies the approve=Y rows of that one batch. Writes apply-<n>.json (the receipt).
 *
 * pnpm ops:owner-bookings-backfill -- --rollback --receipt apply-<n>.json --expected-database <name>
 *     --actor-id <id> --actor-label <name> [--force-after-edit]
 *   Deletes the receipt's bookings this run created (and their refund), with Sheet tombstones.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import mongoose from "mongoose";
import { connectMongo } from "../../src/db";
import { getMongoDatabaseName } from "../../src/config/domain";
import { Agent } from "../../src/models/Agent";
import { BookedLead } from "../../src/models/BookedLead";
import { Customer } from "../../src/models/Customer";
import { getCallLeadModel } from "../../src/models/CallLead";
import { getFormLeadModel } from "../../src/models/FormLead";
import { getGranotBookingReconciliationCaseModel } from "../../src/models/GranotBookingReconciliationCase";
import { getLeadSourceCompanyModel } from "../../src/models/LeadSourceCompany";
import { getLeadSourceGranularityModel } from "../../src/models/LeadSourceGranularity";
import { Merchant } from "../../src/models/Merchant";
import { bookingJobDigits } from "../../src/services/bookings/bookingIdentity";
import {
  runExistingCreateCancellation,
  runExistingDeleteBookedLead,
  runOwnerBackfillBooking,
} from "../../src/services/domainCommands/existingWrites";
import type { DurableActor } from "../../src/services/durableWork/types";
import {
  applyOwnerBookingsBatch, customerKey, planOwnerBookingsBackfill, reviewCsv, rollbackOwnerBookingsBatch,
  type ApplyDependencies, type CatalogEntry, type LeadView, type OwnerWorkbook, type Plan, type PlanSnapshot, type Receipt,
} from "./ownerBookingsBackfill";

const OWNER_SHEET_COPY = "1jjqfDB6SYU9PqE_e1Cbj-BVcts6WwtyaAkJ9aiSQeDY";

// Master Booked rows go through the durable outbox (drained by the production worker), never as
// best-effort direct writes from this short-lived process: batch 1 lost 3 direct writes when it exited.
process.env.SHEET_SYNC_MODE = "queued";

const { values } = parseArgs({
  options: {
    owner: { type: "string" }, from: { type: "string", default: "2026-04-30" }, to: { type: "string", default: "2026-08-31" },
    "owner-sheet": { type: "string", default: OWNER_SHEET_COPY }, "out-dir": { type: "string", default: "outputs/owner-bookings-backfill" },
    apply: { type: "boolean", default: false }, rollback: { type: "boolean", default: false },
    plan: { type: "string" }, checksum: { type: "string" }, batch: { type: "string" }, "batch-checksum": { type: "string" },
    approvals: { type: "string" }, receipt: { type: "string" }, "force-after-edit": { type: "boolean", default: false },
    "expected-database": { type: "string" }, "actor-id": { type: "string" }, "actor-label": { type: "string" },
  },
});

const catalog = (rows: Array<Record<string, any>>): CatalogEntry[] => rows.map((r) => ({
  id: String(r._id), name: String(r.name), normalized_name: String(r.normalized_name), aliases: (r.name_aliases ?? []).map(String), active: r.active === true,
}));

async function loadSnapshot(workbook: OwnerWorkbook): Promise<PlanSnapshot> {
  await connectMongo();
  const booked = await BookedLead.find({}).select({
    job_digits: 1, job_no: 1, job_aliases: 1, customer_name: 1, customer: 1, lead_ref: 1, lead_model: 1, book_date: 1,
  }).lean().exec() as Array<Record<string, any>>;
  // A lead-backed booking usually has no `customer_name` of its own: its name is on the Customer and the lead.
  const ids = (pick: (b: Record<string, any>) => unknown) => booked.map(pick).filter(Boolean).map((v) => String(v));
  const [customers, formNames, callNames] = await Promise.all([
    Customer.find({ _id: { $in: ids((b) => b.customer) } }).select({ full_name: 1 }).lean().exec(),
    getFormLeadModel().find({ _id: { $in: ids((b) => b.lead_model === "FormLead" && b.lead_ref) } }).select({ name: 1 }).lean().exec(),
    getCallLeadModel().find({ _id: { $in: ids((b) => b.lead_model === "CallLead" && b.lead_ref) } }).select({ name: 1 }).lean().exec(),
  ]);
  const nameOf = new Map<string, string>([
    ...customers.map((c: Record<string, any>) => [String(c._id), String(c.full_name ?? "")] as [string, string]),
    ...[...formNames, ...callNames].map((l: Record<string, any>) => [String(l._id), String(l.name ?? "")] as [string, string]),
  ]);
  const bookedDigits = new Set<string>();
  const bookedByCustomer: PlanSnapshot["bookedByCustomer"] = new Map();
  for (const b of booked) {
    for (const v of [b.job_digits, bookingJobDigits(b.job_no), ...(b.job_aliases ?? []).map((a: string) => bookingJobDigits(a))]) if (v) bookedDigits.add(String(v));
    const entry = { job_no: String(b.job_no ?? ""), book_date: b.book_date ? new Date(b.book_date).toISOString().slice(0, 10) : "" };
    const names = [b.customer_name, nameOf.get(String(b.customer)), nameOf.get(String(b.lead_ref))];
    for (const key of new Set(names.map(customerKey).filter(Boolean))) (bookedByCustomer.get(key) ?? bookedByCustomer.set(key, []).get(key)!).push(entry);
  }
  const [agents, merchants, granularities, companies] = await Promise.all([
    Agent.find({}).lean().exec(), Merchant.find({}).lean().exec(),
    getLeadSourceGranularityModel().find({}).lean().exec(), getLeadSourceCompanyModel().find({}).select({ company_slug: 1 }).lean().exec(),
  ]);
  const slug = new Map(companies.map((c) => [String(c._id), String(c.company_slug)]));

  const digits = [...new Set((workbook["Booked Deals"] ?? []).map((r) => String(r["Job Number:"] ?? "").match(/\d{7}/)?.[0]).filter(Boolean))] as string[];
  const variants = digits.flatMap((d) => [d, `P${d}`]);
  const calls = await getCallLeadModel().find({ normalized_job_no: { $in: variants } })
    .select({ normalized_job_no: 1, booked: 1, cancelled: 1, duplicate: 1, created_on_unmatched: 1 }).lean().exec();
  const callsByDigits = new Map<string, LeadView[]>();
  for (const c of calls as Array<Record<string, any>>) {
    const d = bookingJobDigits(c.normalized_job_no);
    if (!d) continue;
    const view: LeadView = { model: "CallLead", id: String(c._id), eligible: !c.booked && !c.cancelled && c.duplicate !== true && c.created_on_unmatched !== true };
    (callsByDigits.get(d) ?? callsByDigits.set(d, []).get(d)!).push(view);
  }
  const lids = [...new Set((workbook["Booked Deals"] ?? []).map((r) => String(r.LID ?? "").trim().toUpperCase()).filter((l) => /^[0-9A-F]{8}-/.test(l)))];
  const forms = await getFormLeadModel().find({ normalized_lid: { $in: lids } })
    .select({ normalized_lid: 1, booked: 1, cancelled: 1, duplicate: 1, bad_lead: 1 }).lean().exec();
  const formsByLid = new Map<string, LeadView[]>();
  for (const f of forms as Array<Record<string, any>>) {
    const view: LeadView = { model: "FormLead", id: String(f._id), eligible: !f.booked && !f.cancelled && f.duplicate !== true && !f.bad_lead };
    const key = String(f.normalized_lid);
    (formsByLid.get(key) ?? formsByLid.set(key, []).get(key)!).push(view);
  }
  const cases = await getGranotBookingReconciliationCaseModel().find({ normalized_job_no: { $in: variants }, state: "open" })
    .select({ normalized_job_no: 1 }).lean().exec();
  const openGranotCasesByDigits = new Map<string, string[]>();
  for (const c of cases) {
    const d = bookingJobDigits(c.normalized_job_no);
    if (d) (openGranotCasesByDigits.get(d) ?? openGranotCasesByDigits.set(d, []).get(d)!).push(String(c._id));
  }
  return {
    database: getMongoDatabaseName(),
    bookedDigits,
    bookedByCustomer,
    agents: catalog(agents as Array<Record<string, any>>),
    merchants: catalog(merchants as Array<Record<string, any>>),
    granularities: granularities.map((g: Record<string, any>) => ({
      id: String(g._id), crm_label: String(g.crm_label), channel: g.channel, active: g.active === true,
      company_slug: slug.get(String(g.source_company)) ?? "", priority: Number(g.priority ?? 0),
    })),
    callsByDigits,
    formsByLid,
    openGranotCasesByDigits,
  };
}

const deps: ApplyDependencies = {
  connect: connectMongo,
  database: getMongoDatabaseName,
  bookingIdByDigits: async (digits) => {
    const b = await BookedLead.findOne({ job_digits: digits }).select({ _id: 1 }).lean().exec();
    return b ? String(b._id) : null;
  },
  loadBooking: async (id) => {
    const b = await BookedLead.findById(id).select({ domain_revision: 1, booking_origin: 1, provenance: 1 }).lean().exec() as Record<string, any> | null;
    return b ? {
      domain_revision: Number(b.domain_revision ?? 0), booking_origin: b.booking_origin ?? null,
      plan_checksum: b.provenance?.plan_checksum ?? null, batch: b.provenance?.batch ?? null,
    } : null;
  },
  backfill: (input) => runOwnerBackfillBooking(input),
  createCancellation: (input) => runExistingCreateCancellation(input),
  deleteBooking: (input) => runExistingDeleteBookedLead(input),
};

function actor(): DurableActor {
  for (const flag of ["expected-database", "actor-id", "actor-label"] as const) if (!values[flag]) throw new Error(`--${flag} is required`);
  return {
    actor_type: "owner", actor_role: "owner", actor_id: values["actor-id"]!, actor_label: values["actor-label"]!,
    request_id: `owner-bookings-backfill:${randomUUID()}`, origin: "vantage_admin",
  };
}

async function main() {
  const outDir = values["out-dir"]!;
  mkdirSync(outDir, { recursive: true });
  if (values.rollback) {
    if (!values.receipt) throw new Error("--receipt is required with --rollback");
    const receipt = JSON.parse(readFileSync(values.receipt, "utf8")) as Receipt;
    const result = await rollbackOwnerBookingsBatch(receipt, { expectedDatabase: values["expected-database"] ?? "", actor: actor(), forceAfterEdit: values["force-after-edit"] }, deps);
    const out = join(outDir, `rollback-${receipt.batch}.json`);
    writeFileSync(out, JSON.stringify({ receipt: values.receipt, ...result }, null, 2));
    console.log(JSON.stringify({ rollback: true, batch: receipt.batch, deleted: result.deleted.length, skipped: result.skipped, failed: result.failed, file: out }, null, 2));
    if (result.failed.length) process.exitCode = 1;
    return;
  }
  if (values.apply) {
    for (const flag of ["plan", "checksum", "batch", "batch-checksum", "approvals"] as const) if (!values[flag]) throw new Error(`--${flag} is required with --apply`);
    const plan = JSON.parse(readFileSync(values.plan!, "utf8")) as Plan;
    const receipt = await applyOwnerBookingsBatch(plan, {
      checksum: values.checksum!, batch: Number(values.batch), batchChecksum: values["batch-checksum"]!,
      approvalsText: readFileSync(values.approvals!, "utf8"), expectedDatabase: values["expected-database"] ?? "", actor: actor(),
    }, deps);
    const out = join(outDir, `apply-${receipt.batch}.json`);
    writeFileSync(out, JSON.stringify(receipt, null, 2));
    console.log(JSON.stringify({ applied: true, batch: receipt.batch, created: receipt.created.length, refunds: receipt.created.filter((c) => c.refund).length, skipped: receipt.skipped.length, failed: receipt.failed, receipt: out }, null, 2));
    if (receipt.failed.length) process.exitCode = 1;
    return;
  }
  if (!values.owner) throw new Error("--owner is required for the dry run");
  const ownerText = readFileSync(values.owner, "utf8");
  const workbook = JSON.parse(ownerText) as OwnerWorkbook;
  const plan = planOwnerBookingsBackfill({ workbook, ownerText, ownerSheet: values["owner-sheet"]!, from: values.from!, to: values.to! }, await loadSnapshot(workbook));
  const planFile = join(outDir, "plan.json"), reviewFile = join(outDir, "plan-review.csv");
  writeFileSync(planFile, JSON.stringify(plan, null, 2));
  writeFileSync(reviewFile, reviewCsv(plan));
  console.log(JSON.stringify({
    dry_run: true, database: plan.database, checksum: plan.checksum, window: plan.window, totals: plan.totals,
    batches: plan.batches.map((b) => ({ batch: b.batch, jobs: b.jobs.length, checksum: b.checksum })),
    needs_decision: plan.items.filter((i) => i.bucket === "C").map((i) => ({ job: i.job_digits, reasons: i.reasons })),
    plan_file: planFile, review_file: reviewFile,
  }, null, 2));
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => mongoose.disconnect().catch(() => undefined));
