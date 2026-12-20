import { reportingEligibleCallLeadFilter, hasReportingEligibleCall } from "../leads/callLeadAdmission";
/**
 * Granot Form sibling update (Owner 2026-10-28; `job-number-pending-investigation/SPECIFICATION.md` S2).
 *
 * A customer who submits a form and also makes a qualified RingCentral call is one customer with two
 * Leads (two origins, two Sheets tabs, two CPLs). Granot files the job under the Form source, so the
 * Form ladder resolves the Form Lead and the Call Lead would stay "Job number pending" forever. After a
 * Granot observation lands on the Form Lead, this mirrors the Lead-specific Granot fields onto the
 * qualified Call Lead of the same customer:
 * - `job_no` / `normalized_job_no` (only into an empty field: a different job is never overwritten);
 * - `granot_priority`;
 * - the receiver (`receiver_agent` + name snapshot + source), only over an empty or automatic receiver
 *   (`ringcentral_answered`, `ringcentral_rep_call`, `granot_username_match`), never over `manual` or a
 *   source-less receiver;
 * - `granot_form_sibling` (the pair marker the desk and the job counts read).
 *
 * The Call Lead is found by an equivalent job, else by phone (current/ingested/Granot phone of the Form
 * Lead against the Call Lead's current/ingested phone) within the same Lead Source Company and
 * `FORM_SIBLING_WINDOW_DAYS` of each other. Exactly one qualified, non-duplicate (not `created_on_unmatched`)
 * Call Lead, or nothing. It never creates a Lead, never writes the Form Lead, a Record Link, a Decision
 * or `last_accepted_granot_observation` (the Call ladder keeps its own temporal winner). The Calls row
 * is requested only for a previously synced Call; the sheet writer may restore a missing qualified row.
 */
import { createHash, randomUUID } from "node:crypto";
import mongoose, { type ClientSession } from "mongoose";
import { getCallLeadModel } from "../../models/CallLead";
import { getFormLeadModel } from "../../models/FormLead";
import { jobNumberDigitCore, jobNumbersEquivalent } from "../bookings/bookingIdentity";
import { leadJobNumberFilter } from "../bookings/indexedJobLookup";
import { persistEntityChangeMutations } from "../domainCommands/entityChange";
import { executeCanonicalCommandWithPostCommit } from "../domainCommands/idempotency";
import type { CanonicalCommandContext } from "../domainCommands/types";
import type { DurableActor } from "../durableWork";
import type { ObservationChannel } from "./types";
import { finalizeSheetSync } from "../sheetSync/sheetSyncCoordinator";
import { enqueueSheetSyncJob } from "../sheetSync/sheetSyncOutbox.service";
import { getCallLeadReportingDecision } from "../leads/callLeadReportingDisposition";
import { noSyncAppliesToNormalTabs } from "../sheetSync/noSyncLead";

export const FORM_SIBLING_WINDOW_DAYS = 45;
const DAY_MS = 86_400_000;
/** Automatic receivers a Granot-named rep replaces (`leadDesiredState.ts` E5/E6); `manual` and source-less are protected. */
const REPLACEABLE_RECEIVER_SOURCES = new Set(["ringcentral_answered", "ringcentral_rep_call", "granot_username_match"]);

type Id = mongoose.Types.ObjectId | string;
type PhoneSnapshot = { normalized_phone_number?: string | null } | null | undefined;

export type SiblingFormLead = {
  _id: Id;
  duplicate?: boolean | null;
  bad_lead?: string | null;
  job_no?: string | null;
  normalized_job_no?: string | null;
  granot_priority?: string | null;
  receiver_agent?: Id | null;
  receiver_agent_name_snapshot?: string | null;
  receiver_agent_source?: string | null;
  receiver_agent_source_value?: string | null;
  lead_source_company?: Id | null;
  normalized_phone_number?: string | null;
  ingested_contact_snapshot?: PhoneSnapshot;
  granot_contact_snapshot?: PhoneSnapshot;
  createdAt?: Date | null;
};

export type SiblingCallLead = {
  form_fill?: boolean | null;
  external_sheet_review?: unknown;
  ringcentral?: unknown;
  external_call_admission?: unknown;
  source_company?: string | null;
  source_granularity_id?: Id | null;
  _id: Id;
  duplicate?: boolean | null;
  created_on_unmatched?: boolean | null;
  no_sync?: boolean | null;
  job_no?: string | null;
  normalized_job_no?: string | null;
  granot_priority?: string | null;
  receiver_agent?: Id | null;
  receiver_agent_source?: string | null;
  lead_source_company?: Id | null;
  createdAt?: Date | null;
  domain_revision?: number | null;
  granot_form_sibling?: {
    form_lead_id?: Id | null; normalized_job_no?: string | null; basis?: string | null;
    call_normalized_job_no?: string | null; jobs_differ?: boolean | null;
  } | null;
  sheet_sync?: Array<{ target?: string | null; status?: string | null; row_number?: number | null }> | null;
};

export type SiblingSkipReason =
  | "form_ineligible"
  | "no_call_sibling"
  | "multiple_call_siblings"
  | "sibling_of_other_form"
  | "already_current";

export type SiblingPlan =
  | Readonly<{ kind: "skip"; reason: SiblingSkipReason }>
  | Readonly<{ kind: "update"; call_id: string; basis: "job_no" | "phone_source_company"; jobs_differ: boolean; set: Record<string, unknown> }>;

export const SIBLING_FORM_PROJECTION = {
  duplicate: 1, bad_lead: 1, job_no: 1, normalized_job_no: 1, granot_priority: 1,
  receiver_agent: 1, receiver_agent_name_snapshot: 1, receiver_agent_source: 1, receiver_agent_source_value: 1,
  lead_source_company: 1, normalized_phone_number: 1,
  "ingested_contact_snapshot.normalized_phone_number": 1, "granot_contact_snapshot.normalized_phone_number": 1, createdAt: 1,
} as const;

export const SIBLING_CALL_PROJECTION = {
  form_fill: 1, external_sheet_review: 1,
  ringcentral: 1, external_call_admission: 1, source_company: 1, source_granularity_id: 1,
  duplicate: 1, created_on_unmatched: 1, no_sync: 1, job_no: 1, normalized_job_no: 1, granot_priority: 1,
  receiver_agent: 1, receiver_agent_source: 1, lead_source_company: 1, createdAt: 1, domain_revision: 1,
  granot_form_sibling: 1, "sheet_sync.target": 1, "sheet_sync.status": 1, "sheet_sync.row_number": 1,
} as const;

/** The Form Lead's phones that may identify its Call sibling (current, ingested, Granot). */
export function formSiblingPhones(form: SiblingFormLead): string[] {
  return [...new Set([form.normalized_phone_number, form.ingested_contact_snapshot?.normalized_phone_number,
    form.granot_contact_snapshot?.normalized_phone_number].filter((phone): phone is string => Boolean(phone)))];
}

const same = (a: unknown, b: unknown) => a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);
const eligibleSibling = (call: SiblingCallLead) => hasReportingEligibleCall(call) && call.duplicate !== true && call.created_on_unmatched !== true;

/**
 * Which Call Lead mirrors the Form Lead's job and what to write (pure). `jobMatches` are Call Leads whose
 * job is equivalent to the Form's; `phoneMatches` are Call Leads sharing one of its phones.
 */
export function planFormSiblingUpdate(
  form: SiblingFormLead,
  jobMatches: readonly SiblingCallLead[],
  phoneMatches: readonly SiblingCallLead[],
  now: Date,
): SiblingPlan {
  const job = form.normalized_job_no;
  if (form.duplicate === true || form.bad_lead || !job || !form.job_no) return { kind: "skip", reason: "form_ineligible" };
  const byJob = jobMatches.filter((call) => eligibleSibling(call) && jobNumbersEquivalent(call.normalized_job_no, job));
  let target: SiblingCallLead;
  let basis: "job_no" | "phone_source_company";
  if (byJob.length > 1) return { kind: "skip", reason: "multiple_call_siblings" };
  if (byJob.length === 1) {
    target = byJob[0]!;
    basis = "job_no";
  } else {
    const formAt = form.createdAt ? +form.createdAt : null;
    const inPhoneScope = (call: SiblingCallLead) => eligibleSibling(call) && same(call.lead_source_company, form.lead_source_company)
      && formAt !== null && call.createdAt instanceof Date && Math.abs(+call.createdAt - formAt) <= FORM_SIBLING_WINDOW_DAYS * DAY_MS;
    const byPhone = phoneMatches.filter((call) => inPhoneScope(call) && !call.normalized_job_no);
    if (byPhone.length > 1) return { kind: "skip", reason: "multiple_call_siblings" };
    if (byPhone.length === 1) {
      target = byPhone[0]!;
      basis = "phone_source_company";
    } else {
      // Second Granot job (Owner 2026-12-19): the rep opened a new Granot record for the caller. Record the
      // pair so intake can credit the original Form, but never copy job, priority or receiver onto the Call.
      const secondJob = phoneMatches.filter((call) => inPhoneScope(call) && Boolean(call.normalized_job_no));
      if (secondJob.length === 0) return { kind: "skip", reason: "no_call_sibling" };
      if (secondJob.length > 1) return { kind: "skip", reason: "multiple_call_siblings" };
      return planSecondJobSibling(form, secondJob[0]!, now);
    }
  }
  const linked = target.granot_form_sibling;
  if (linked?.form_lead_id && !same(linked.form_lead_id, form._id)) return { kind: "skip", reason: "sibling_of_other_form" };

  const set: Record<string, unknown> = {};
  if (!target.normalized_job_no) {
    set.job_no = form.job_no;
    set.normalized_job_no = job;
  }
  if (form.granot_priority && form.granot_priority !== target.granot_priority) set.granot_priority = form.granot_priority;
  const receiverOpen = !target.receiver_agent || REPLACEABLE_RECEIVER_SOURCES.has(target.receiver_agent_source ?? "");
  if (form.receiver_agent && form.receiver_agent_name_snapshot && receiverOpen && !same(form.receiver_agent, target.receiver_agent)) {
    set.receiver_agent = new mongoose.Types.ObjectId(String(form.receiver_agent));
    set.receiver_agent_name_snapshot = form.receiver_agent_name_snapshot;
    set.receiver_agent_source = form.receiver_agent_source ?? "granot_username_match";
    if (form.receiver_agent_source_value) set.receiver_agent_source_value = form.receiver_agent_source_value;
    set.receiver_agent_set_at = now;
  }
  if (!linked?.form_lead_id || linked.normalized_job_no !== job) {
    set.granot_form_sibling = { form_lead_id: new mongoose.Types.ObjectId(String(form._id)), normalized_job_no: job, basis, linked_at: now };
  }
  if (!Object.keys(set).length) return { kind: "skip", reason: "already_current" };
  return { kind: "update", call_id: String(target._id), basis, jobs_differ: false, set };
}

/** The pair marker for a Call that holds a different Granot job than its Form (pure). Writes the marker only. */
function planSecondJobSibling(form: SiblingFormLead, call: SiblingCallLead, now: Date): SiblingPlan {
  const linked = call.granot_form_sibling;
  if (linked?.form_lead_id && !same(linked.form_lead_id, form._id)) return { kind: "skip", reason: "sibling_of_other_form" };
  if (linked?.form_lead_id && linked.normalized_job_no === form.normalized_job_no
    && linked.call_normalized_job_no === call.normalized_job_no && linked.jobs_differ === true) {
    return { kind: "skip", reason: "already_current" };
  }
  return { kind: "update", call_id: String(call._id), basis: "phone_source_company", jobs_differ: true, set: {
    granot_form_sibling: {
      form_lead_id: new mongoose.Types.ObjectId(String(form._id)), normalized_job_no: form.normalized_job_no,
      basis: "phone_source_company", call_normalized_job_no: call.normalized_job_no, jobs_differ: true, linked_at: now,
    },
  } };
}

/** Loads the Form Lead and its candidate Call siblings (indexed: Call `normalized_job_no`, `normalized_phone_number`). */
export async function loadFormSiblingCandidates(formLeadId: string, session?: ClientSession) {
  const form = await getFormLeadModel().findById(formLeadId, SIBLING_FORM_PROJECTION).session(session ?? null).lean<SiblingFormLead>();
  if (!form?.normalized_job_no) return { form, jobMatches: [], phoneMatches: [] };
  const phones = formSiblingPhones(form);
  const calls = getCallLeadModel();
  // Sequential: inside the command these reads share one transaction session.
  const jobMatches = await calls.find({ $and: [reportingEligibleCallLeadFilter(), leadJobNumberFilter(form.normalized_job_no)] }, SIBLING_CALL_PROJECTION)
    .limit(10).session(session ?? null).lean<SiblingCallLead[]>();
  // A Job match (including ambiguity) decides the ladder. Repeated observations of an established
  // pair need no fallback phone query; the pure planner still applies all eligibility protections.
  const hasJobCandidate = jobMatches.some(call => eligibleSibling(call) && jobNumbersEquivalent(call.normalized_job_no, form.normalized_job_no));
  const phoneMatches = !hasJobCandidate && phones.length && form.lead_source_company
    ? await calls.find({ $and: [reportingEligibleCallLeadFilter()], lead_source_company: form.lead_source_company, $or: [
      { normalized_phone_number: { $in: phones } }, { "ingested_contact_snapshot.normalized_phone_number": { $in: phones } },
    ] }, SIBLING_CALL_PROJECTION).limit(10).session(session ?? null).lean<SiblingCallLead[]>()
    : [];
  return { form, jobMatches, phoneMatches };
}

/**
 * Which of these Form Leads the sibling update would write now (read-only; the scheduled Estimates catch-up).
 * Two batched, time-bounded reads load the candidate Calls with the planner's fields:
 * - eligible Calls holding a Form's exact job or its digit core (the Job basis);
 * - eligible Calls in a Form's Lead Source Company sharing one of its phones (the phone basis, jobless or
 *   holding a second Granot job; the planner applies the `FORM_SIBLING_WINDOW_DAYS` window). The read uses the two phone indexes; a date range
 *   made the planner pick the company/date index and examine far more documents.
 * Each Form is planned with the unchanged `planFormSiblingUpdate` against those candidates, so an established
 * pair costs no further read. Only a Form that would write is confirmed with the update's own loader, which
 * also sees letter-prefixed job variants. A Call whose only tie is such a variant (`P123` against `X123`)
 * is therefore not found here; the Form's next applied change or webhook still reaches it.
 */
export async function findFormsNeedingSiblingUpdate(formLeadIds: readonly string[], options: { maxTimeMS?: number } = {}): Promise<Set<string>> {
  const needed = new Set<string>();
  if (!formLeadIds.length) return needed;
  const maxTimeMS = options.maxTimeMS ?? 5_000;
  const forms = (await getFormLeadModel().find({ _id: { $in: [...new Set(formLeadIds)] } }, SIBLING_FORM_PROJECTION)
    .maxTimeMS(maxTimeMS).lean<SiblingFormLead[]>())
    .filter((form) => form.duplicate !== true && !form.bad_lead && form.job_no && form.normalized_job_no);
  if (!forms.length) return needed;
  const jobs = [...new Set(forms.flatMap((form) => [form.normalized_job_no!, jobNumberDigitCore(form.normalized_job_no!) ?? form.normalized_job_no!]))];
  const phones = [...new Set(forms.flatMap(formSiblingPhones))];
  // As stored on the Form (normally an ObjectId), the same value the per-Form loader queries with.
  const companies = forms.flatMap((form) => form.lead_source_company ? [form.lead_source_company] : []);
  const calls = getCallLeadModel();
  const byJob = await calls.find({ $and: [reportingEligibleCallLeadFilter(), { normalized_job_no: { $in: jobs } }] }, SIBLING_CALL_PROJECTION)
    .maxTimeMS(maxTimeMS).lean<SiblingCallLead[]>();
  const byPhone = phones.length && companies.length
    ? await calls.find({ $and: [reportingEligibleCallLeadFilter(), { lead_source_company: { $in: companies } },
      { $or: [{ normalized_phone_number: { $in: phones } }, { "ingested_contact_snapshot.normalized_phone_number": { $in: phones } }] }] },
    { ...SIBLING_CALL_PROJECTION, normalized_phone_number: 1, "ingested_contact_snapshot.normalized_phone_number": 1 })
      .maxTimeMS(maxTimeMS).lean<Array<SiblingCallLead & { normalized_phone_number?: string | null; ingested_contact_snapshot?: PhoneSnapshot }>>()
    : [];
  for (const form of forms) {
    const formPhones = formSiblingPhones(form);
    const jobMatches = byJob.filter((call) => jobNumbersEquivalent(call.normalized_job_no, form.normalized_job_no));
    // As the loader: a Job candidate decides the ladder before any phone fallback.
    const phoneMatches = jobMatches.some(eligibleSibling) ? [] : byPhone.filter((call) => same(call.lead_source_company, form.lead_source_company)
      && [call.normalized_phone_number, call.ingested_contact_snapshot?.normalized_phone_number].some((phone) => !!phone && formPhones.includes(phone)));
    if (planFormSiblingUpdate(form, jobMatches, phoneMatches, new Date(0)).kind !== "update") continue;
    const current = await loadFormSiblingCandidates(String(form._id));
    if (current.form && planFormSiblingUpdate(current.form, current.jobMatches, current.phoneMatches, new Date(0)).kind === "update") needed.add(String(form._id));
  }
  return needed;
}

/**
 * Previously delivered canonical Call destination. The shared planner selects its current destination.
 */
export function hasSyncedCallsRow(call: SiblingCallLead): boolean {
  return getCallLeadReportingDecision(call).disposition !== "excluded" && !noSyncAppliesToNormalTabs(call)
    && (call.sheet_sync ?? []).some((entry) => ["master_calls", "master_duplicate_calls", "master_bad_calls"].includes(entry.target ?? "")
      && entry.status === "synced" && typeof entry.row_number === "number" && entry.row_number > 0);
}

export type SiblingResult = Readonly<{ outcome: "updated" | SiblingSkipReason; call_id: string | null; basis: string | null; paths: string[]; sheet: boolean }>;

/**
 * Who runs the update, as the command context validator requires (`domainCommands/commandContext.ts`):
 * - `granot_lifecycle`: the processor, after a Form Lead result, with its own fixed processor actor, the
 *   receipt's initiator and the receipt / Observation / Decision / channel of that result;
 * - `owner_backfill`: an Owner-approved operator run (`vantage_admin`, like the Call move-date repair).
 */
export type SiblingCommandOrigin =
  | Readonly<{ kind: "granot_lifecycle"; actor: DurableActor; initiator: DurableActor; receipt_id: string; observation_id: string;
    decision_id: string; observation_channel: ObservationChannel }>
  | Readonly<{ kind: "owner_backfill"; run_id: string }>;

export function siblingContext(origin: SiblingCommandOrigin, key: string, checksum: string): CanonicalCommandContext {
  const base = { command_id: randomUUID(), idempotency_key: key, payload_checksum: checksum };
  if (origin.kind === "granot_lifecycle") {
    return { ...base, actor: origin.actor, initiator: origin.initiator,
      provenance: { origin: "granot_lifecycle", run_id: null, source_receipt_id: origin.receipt_id, source_connection_key: null,
        observation_id: origin.observation_id, decision_id: origin.decision_id, observation_channel: origin.observation_channel } };
  }
  const actor = { actor_type: "owner" as const, actor_id: "owner-approved-form-sibling-backfill", actor_role: "owner" as const,
    actor_label: "Owner-approved Form/Call sibling backfill", origin: "vantage_admin" as const, request_id: randomUUID() };
  return { ...base, actor, initiator: actor,
    provenance: { origin: "vantage_admin", run_id: origin.run_id, source_receipt_id: null, source_connection_key: null } };
}

/**
 * Applies the Form sibling update for one Form Lead in its own audited transaction (re-planned inside it;
 * the Call Lead write is a compare-and-swap on `domain_revision`). Idempotent per Form Lead, Call Lead
 * revision and written values. Returns what it did.
 */
export async function mirrorFormLeadToCallSibling(formLeadId: string, origin: SiblingCommandOrigin): Promise<SiblingResult> {
  const preview = await loadFormSiblingCandidates(formLeadId);
  if (!preview.form) return { outcome: "form_ineligible", call_id: null, basis: null, paths: [], sheet: false };
  const planned = planFormSiblingUpdate(preview.form, preview.jobMatches, preview.phoneMatches, new Date(0));
  if (planned.kind === "skip") return { outcome: planned.reason, call_id: null, basis: null, paths: [], sheet: false };

  const valueKey = JSON.stringify(Object.entries(planned.set).filter(([path]) => path !== "receiver_agent_set_at" && path !== "granot_form_sibling").sort());
  // The Call Lead's revision is part of the identity: the same values written again after another writer
  // changed the Call Lead are a new command, never a replay of the first one.
  const callRevision = Number([...preview.jobMatches, ...preview.phoneMatches].find((lead) => String(lead._id) === planned.call_id)?.domain_revision ?? 0);
  const key = `granot-form-sibling:${formLeadId}:${planned.call_id}:r${callRevision}:${createHash("sha256").update(valueKey).digest("hex").slice(0, 32)}`;
  const context = siblingContext(origin, key, createHash("sha256").update(`${key}:${valueKey}`).digest("hex"));
  type Sheet = { resource: "source_lead"; operation: "call_lead.update"; leadModel: "CallLead"; leadId: string };
  let result: SiblingResult = { outcome: "already_current", call_id: planned.call_id, basis: planned.basis, paths: [], sheet: false };
  await executeCanonicalCommandWithPostCommit<Sheet | null>({ command_name: "mirrorFormLeadToCallSibling", context,
    operation: async ({ session, now, command_execution_id }) => {
      const current = await loadFormSiblingCandidates(formLeadId, session);
      const plan = current.form ? planFormSiblingUpdate(current.form, current.jobMatches, current.phoneMatches, now) : { kind: "skip" as const, reason: "form_ineligible" as const };
      if (plan.kind === "skip" || plan.call_id !== planned.call_id) {
        result = { outcome: plan.kind === "skip" ? plan.reason : "already_current", call_id: null, basis: null, paths: [], sheet: false };
        return { entity_refs: [], pending: null };
      }
      const call = [...current.jobMatches, ...current.phoneMatches].find((lead) => String(lead._id) === plan.call_id)!;
      const revision = Number(call.domain_revision ?? 0);
      // Only the mirrored fields: saving a hydrated legacy Lead could rerun unrelated normalization hooks.
      const updated = await getCallLeadModel().updateOne({ _id: call._id, domain_revision: revision }, { $set: plan.set }, { session, runValidators: true });
      if (updated.matchedCount !== 1) throw new Error("Call Lead changed during the Form sibling update");
      const paths = Object.keys(plan.set).sort();
      await persistEntityChangeMutations({ session, now, command_name: "mirrorFormLeadToCallSibling", command_execution_id, context,
        mutations: [{ entity: { model: "CallLead", id: plan.call_id }, change_id: new mongoose.Types.ObjectId(), revision_before: revision,
          fields: paths.map((path) => ({ path, ...(readPath(call, path) !== undefined ? { before: readPath(call, path) } : {}), after: plan.set[path] })) }] });
      // Only nominate previously delivered Leads; canonical routing owns destination and stale-row removal.
      const sheet: Sheet | null = hasSyncedCallsRow(call) && (plan.set.job_no !== undefined || plan.set.receiver_agent_name_snapshot !== undefined)
        ? { resource: "source_lead", operation: "call_lead.update", leadModel: "CallLead", leadId: plan.call_id }
        : null;
      if (sheet) await enqueueSheetSyncJob(sheet, { session, createdBy: "api" });
      result = { outcome: "updated", call_id: plan.call_id, basis: plan.basis, paths, sheet: Boolean(sheet) };
      return { entity_refs: [{ model: "CallLead", id: plan.call_id }], pending: sheet };
    },
    finalize: async (sheet) => { if (sheet) await finalizeSheetSync(sheet); },
  });
  return result;
}

function readPath(row: Record<string, unknown> | SiblingCallLead, path: string): unknown {
  const value = (row as Record<string, unknown>)[path];
  return value === null ? undefined : value;
}
