import { findBookingCoveringLinkedJob } from "./formCallPairBooking";
import { readPairingObservations } from "./observationReadFacts";
import { pointReceiptToDecision } from "./receiptDecisionPointer";
import { preserveCaseEvidence, preserveCaseDecision, readCaseObservation, readCaseDecision } from "./caseEvidence";
import mongoose, { type ClientSession } from "mongoose";
import { withTransaction } from "../../db";
import { BookedLead } from "../../models/BookedLead";
import { BookingLeadReconciliationCase } from "../../models/BookingLeadReconciliationCase";
import { CancelledLead } from "../../models/CancelledLead";
import type {
  GranotBookingCaseEvidence,
  GranotBookingReconciliationCaseDocument,
} from "../../models/GranotBookingReconciliationCase";
import { getGranotBookingReconciliationCaseModel } from "../../models/GranotBookingReconciliationCase";
import {
  type GranotObservationDocument,
} from "../../models/GranotObservation";
import {
  projectBookingPriorityPairing,
  type BookingPriorityPairing,
} from "./bookingPriorityPairing";
import { getGranotRecordLinkModel } from "../../models/GranotRecordLink";
import type {
  SynchronizationDecisionDocument,
  SynchronizationDecisionSourceScope,
} from "../../models/SynchronizationDecision";
import { getSynchronizationDecisionModel } from "../../models/SynchronizationDecision";
import { toObjectId } from "../../utils/objectId";
import { emitGranotLifecycleEvent } from "./observability";
import {
  classifyGranotBookingActionFromPayload,
  recordGranotIntakeDailyOperationsFact,
} from "../dailyOperations/recordGranotFacts";
import { setGranotLifecycleOpenBookingCases } from "./metrics";
import type { EvaluatedGate } from "./sourcePolicy";
import { createMongoSourcePolicyStore, resolveSourcePolicy } from "./sourcePolicy";
import type { LeadIdentityResult, SynchronizationMatchMethod } from "./identity";
import { createMongoLeadIdentityStore, resolveLeadIdentity } from "./identity";
import type {
  ExecutionMode,
  EntityRef,
  GranotDiscrepancyReasonCode,
  LeadModel,
  SynchronizationOutcome,
  SynchronizationReasonCode,
} from "./types";

export type BookingReconciliationCurrentContext = {
  observation_id: string;
  receipt_id: string;
  captured_at: Date;
  normalized_job_no?: string;
  job_no_snapshot?: string;
  priority: { canonical?: string; valid: boolean };
  booking_action?: "booked" | "release";
  payload_event_type_raw?: string;
  lifecycle_disposition?: "source_scoped_lead" | "referral_booking" | "deferred";
  reviewed_source_policy?: {
    granot_crm_source_id: string;
    disposition: "source_scoped_lead" | "referral_booking" | "deferred";
    policy_version: string;
  };
  identity: LeadIdentityResult;
  observed_context?: GranotBookingReconciliationCaseDocument["observed_context"];
  record_link_id?: string;
  booking?: {
    id: string;
    has_lead: boolean;
    officially_cancelled: boolean;
    referral: boolean;
    cancellation_id?: string;
    employee_reconciliation_case_id?: string;
    booking_origin?: "employee_booking";
  };
};

export type BookingLeadSuggestion = {
  lead_ref: { model: LeadModel; id: string };
  confidence: "high" | "medium";
  match_method: SynchronizationMatchMethod;
  reason_codes: string[];
};

export type BookingLeadCandidateProjection = BookingLeadSuggestion & {
  suggested: boolean;
};

export type BookingCandidateBrowserPolicy = {
  confidence: "high" | "medium";
  match_method: SynchronizationMatchMethod;
  reason_codes: string[];
  in_source_scope: boolean;
  suggested: boolean;
  requires_override_reason: boolean;
};

export type BookingReconciliationNoCaseReason =
  | "missing_job_number"
  | "not_booking_evidence"
  | "opposite_action_kind"
  | "priority_5_existing_booking"
  | "priority_5_ineligible_target"
  | "employee_reconciliation_missing";

export type BookingReconciliationClassification =
  | {
      kind: "case";
      mode: "create_missing_booking" | "review_existing_booking" | "create_referral_booking";
      evidence_action: "priority_5" | "booked" | "release";
      deterministic_booking_id?: string;
    }
  | {
      kind: "employee_booking_lead_reconciliation";
      case_id: string;
    }
  | {
      kind: "booking_discrepancy_required";
      reason_code: GranotDiscrepancyReasonCode;
    }
  | {
      kind: "already_current";
      reason_code: "booking_already_cancelled";
      booking_id: string;
      cancellation_id?: string;
    }
  | {
      kind: "none";
      reason: BookingReconciliationNoCaseReason;
    };

export type PreparedBookingReconciliationDecision = {
  receipt_id: mongoose.Types.ObjectId;
  observation_id: mongoose.Types.ObjectId;
  attempt: number;
  execution_mode: ExecutionMode;
  outcome: SynchronizationOutcome;
  reason_code: SynchronizationReasonCode;
  match_method?: SynchronizationMatchMethod;
  source_scope?: SynchronizationDecisionSourceScope;
  source_policy?: SynchronizationDecisionDocument["source_policy"];
  candidates: SynchronizationDecisionDocument["candidates"];
  evaluated_gates: EvaluatedGate[];
  effects: SynchronizationDecisionDocument["effects"];
  decided_at: Date;
};

export type CaseEffectResult =
  | {
      kind: "opened" | "refreshed";
      case_ref: { model: "GranotBookingReconciliationCase"; id: string };
      outcome: "linked";
      reason_code: "booking_case_opened" | "booking_case_refreshed";
      mode?: GranotBookingReconciliationCaseDocument["mode"];
      case_revision?: number;
      evidence_revision?: number;
      normalized_job_no?: string;
      booking_action?: "booked" | "release";
      payload_event_type_raw?: string;
      replayed?: boolean;
    }
  | { kind: "none"; reason: BookingReconciliationNoCaseReason }
  | { kind: "employee_booking_lead_reconciliation"; case_id: string }
  | { kind: "booking_discrepancy_required"; reason_code: GranotDiscrepancyReasonCode }
  | {
      kind: "already_current";
      outcome: "already_current";
      reason_code: "booking_already_cancelled";
      target: { model: "BookedLead" | "CancelledLead"; id: string };
    };

export type BookingCaseRefreshInput = {
  case_id: mongoose.Types.ObjectId;
  evidence: GranotBookingCaseEvidence;
  observed_context: GranotBookingReconciliationCaseDocument["observed_context"];
  suggested_lead?: GranotBookingReconciliationCaseDocument["suggested_lead"];
  suggestion_changed: boolean;
  priority_pairing?: GranotBookingReconciliationCaseDocument["priority_pairing"];
};

export interface BookingReconciliationPersistenceStore {
  withTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T>;
  loadCurrentContext(
    observationId: string,
    session: ClientSession,
  ): Promise<BookingReconciliationCurrentContext>;
  findOpenCase(
    normalizedJobNo: string,
    session: ClientSession,
  ): Promise<GranotBookingReconciliationCaseDocument | null>;
  findMaxSequence(normalizedJobNo: string, session: ClientSession): Promise<number>;
  insertCase(
    row: GranotBookingReconciliationCaseDocument,
    session: ClientSession,
  ): Promise<GranotBookingReconciliationCaseDocument>;
  refreshCase(
    input: BookingCaseRefreshInput,
    session: ClientSession,
  ): Promise<GranotBookingReconciliationCaseDocument>;
  insertDecision(
    decision: SynchronizationDecisionDocument,
    receiptId: mongoose.Types.ObjectId,
    session: ClientSession,
  ): Promise<void>;
  findDecision?(
    observationId: mongoose.Types.ObjectId,
    attempt: number,
    session: ClientSession,
  ): Promise<SynchronizationDecisionDocument | null>;
  countOpenCasesByMode(
    session?: ClientSession,
  ): Promise<Array<{ mode: string; count: number }>>;
  listJobObservations?(
    normalizedJobNo: string,
    session: ClientSession,
  ): Promise<Array<
    Pick<
      GranotObservationDocument,
      | "_id"
      | "receipt_id"
      | "captured_at"
      | "route_event_class"
      | "payload_event_type_raw"
      | "priority"
      | "identity"
      | "booking_action"
    >
  >>;
}

export interface GranotBookingReconciliation {
  reconcileObservation(input: {
    observation_id: string;
    decision_id: string;
  }): Promise<CaseEffectResult>;
}

export { confirmBooking } from "./bookingConfirmation";
export { createReferralBooking } from "./referralBooking";
export {
  updateExistingBooking,
  noAction,
  confirmCancellation,
  UPDATE_BOOKING_COMMAND_NAME,
  BOOKING_NO_ACTION_COMMAND_NAME,
} from "./bookingOwnerCommands";
export type {
  BookingOwnerCommandResult,
  ConfirmBookingInput,
} from "./bookingConfirmation";
export type { ReferralBookingInput } from "./referralBooking";
export type {
  UpdateExistingBookingInput,
  BookingNoActionInput,
  ConfirmCancellationInput,
} from "./bookingOwnerCommands";

export function createGranotBookingReconciliation(input: {
  prepared: PreparedBookingReconciliationDecision;
  store?: BookingReconciliationPersistenceStore;
}): GranotBookingReconciliation {
  return {
    reconcileObservation: (ids) =>
      reconcilePreparedObservation(
        ids,
        input.prepared,
        input.store ?? createMongoBookingReconciliationStore(),
      ),
  };
}

async function reconcilePreparedObservation(
  input: { observation_id: string; decision_id: string },
  prepared: PreparedBookingReconciliationDecision,
  store: BookingReconciliationPersistenceStore,
): Promise<CaseEffectResult> {
  assertPreparedInput(input, prepared);
  if (
    prepared.execution_mode !== "live" ||
    !prepared.evaluated_gates.every((gate) => gate.allowed)
  ) {
    throw new Error("Booking reconciliation requires a prepared live Decision with all gates allowed.");
  }

  let result: CaseEffectResult | undefined;
  for (let raceAttempt = 0; raceAttempt < 2; raceAttempt += 1) {
    try {
      result = await reconcileInTransaction(input, prepared, store);
      break;
    } catch (error) {
      if (raceAttempt === 1 || !isRetryableBookingCaseRace(error)) throw error;
    }
  }
  if (!result) throw new Error("Booking reconciliation did not produce a result.");

  if (result.kind === "opened" || result.kind === "refreshed") {
    await recomputeOpenCaseGauge(store);
    await emitGranotLifecycleEvent({
      eventKey: `granot_lifecycle.${result.reason_code}`,
      category: "booking",
      workflow: "granot_booking_reconciliation",
      summary: result.kind === "opened"
        ? "Granot Booking reconciliation case opened"
        : "Granot Booking reconciliation case refreshed",
      details: {
        case_id: result.case_ref.id,
        observation_id: input.observation_id,
        decision_id: input.decision_id,
        mode: result.mode ?? "unknown",
        kind: "booking",
        case_revision: result.case_revision,
        evidence_revision: result.evidence_revision,
      },
    });
    if (!result.replayed) {
      await recordGranotIntakeDailyOperationsFact({
        case_id: result.case_ref.id,
        kind: result.kind,
        revision: result.evidence_revision,
        job_no: result.normalized_job_no ?? null,
        receipt_id: String(prepared.receipt_id),
        decision_id: input.decision_id,
        booking_action: result.booking_action ?? null,
        captureAlreadyClassified: didCaptureClassifyBookingAction(
          result.payload_event_type_raw,
        ),
      });
    }
  }
  return result;
}

function caseBookingAction(
  current: BookingReconciliationCurrentContext,
): "booked" | "release" | undefined {
  if (current.booking_action === "booked" || current.booking_action === "release") {
    return current.booking_action;
  }
  return undefined;
}

function didCaptureClassifyBookingAction(
  payloadEventTypeRaw: string | undefined,
): boolean {
  return classifyGranotBookingActionFromPayload({
    event_type: payloadEventTypeRaw,
  }) != null;
}

async function recomputeOpenCaseGauge(
  store: BookingReconciliationPersistenceStore,
): Promise<void> {
  try {
    const counts = await store.countOpenCasesByMode();
    for (const mode of ["create_missing_booking", "review_existing_booking", "create_referral_booking"] as const) {
      setGranotLifecycleOpenBookingCases(
        mode,
        counts.find((row) => row.mode === mode)?.count ?? 0,
      );
    }
  } catch {
    // Metrics are best-effort and cannot turn a committed case into a caller-visible failure.
  }
}

async function reconcileInTransaction(
  input: { observation_id: string; decision_id: string },
  prepared: PreparedBookingReconciliationDecision,
  store: BookingReconciliationPersistenceStore,
): Promise<CaseEffectResult> {
  return store.withTransaction(async (session) => {
    const current = await store.loadCurrentContext(input.observation_id, session);
    if (
      current.observation_id !== input.observation_id ||
      current.receipt_id !== String(prepared.receipt_id)
    ) {
      throw new Error("Prepared Booking reconciliation evidence no longer matches current Observation context.");
    }
    const classification = classifyBookingReconciliation(current);
    if (classification.kind === "none") {
      if (classification.reason === "employee_reconciliation_missing") {
        await store.insertDecision(
          decisionDocument(toObjectId(input.decision_id), prepared),
          prepared.receipt_id,
          session,
        );
      }
      return classification;
    }
    if (classification.kind === "booking_discrepancy_required") {
      return classification;
    }
    if (classification.kind === "already_current") {
      const target = classification.cancellation_id
        ? { model: "CancelledLead" as const, id: classification.cancellation_id }
        : { model: "BookedLead" as const, id: classification.booking_id };
      await store.insertDecision(
        decisionDocument(toObjectId(input.decision_id), prepared, {
          outcome: "already_current",
          reason_code: "booking_already_cancelled",
          target,
          effects: [],
        }),
        prepared.receipt_id,
        session,
      );
      return {
        kind: "already_current",
        outcome: "already_current",
        reason_code: "booking_already_cancelled",
        target,
      };
    }
    if (classification.kind !== "case") {
      await store.insertDecision(
        decisionDocument(toObjectId(input.decision_id), prepared),
        prepared.receipt_id,
        session,
      );
      return classification;
    }
    if (current.lifecycle_disposition === "referral_booking") {
      const currentPolicy = current.reviewed_source_policy;
      const preparedPolicy = prepared.source_policy;
      if (
        !currentPolicy || !preparedPolicy ||
        currentPolicy.granot_crm_source_id !== String(preparedPolicy.granot_crm_source_id) ||
        currentPolicy.disposition !== preparedPolicy.disposition ||
        currentPolicy.policy_version !== preparedPolicy.policy_version
      ) {
        throw new Error("Reviewed Referral source policy changed before case persistence.");
      }
    }

    if (classification.evidence_action !== "booked" && classification.evidence_action !== "release") {
      throw new Error("Booking case persist requires actual Booked or Release evidence.");
    }
    const evidence: GranotBookingCaseEvidence = {
      observation_id: prepared.observation_id,
      decision_id: toObjectId(input.decision_id),
      captured_at: current.captured_at,
      action: classification.evidence_action,
    };
    const priority_pairing = await computePersistedPriorityPairing(
      current,
      store,
      session,
      prepared.decided_at,
    );
    const observed_context = observedContext(current);
    const suggestion = classification.mode === "create_referral_booking"
      ? undefined
      : toBookingLeadSuggestion(current.identity);
    const suggested_lead = suggestion
      ? {
          lead_ref: {
            model: suggestion.lead_ref.model,
            id: toObjectId(suggestion.lead_ref.id),
          },
          confidence: suggestion.confidence,
          match_method: suggestion.match_method,
          reason_codes: suggestion.reason_codes,
        }
      : undefined;

    const existing = await store.findOpenCase(current.normalized_job_no!, session);
    let row: GranotBookingReconciliationCaseDocument;
    let effect: "booking_case_opened" | "booking_case_refreshed";
    if (existing) {
      if (existing.evidence.some((row) => String(row.observation_id) === input.observation_id)) {
        const priorDecision = await store.findDecision?.(
          prepared.observation_id,
          prepared.attempt,
          session,
        );
        if (priorDecision && String(priorDecision._id) !== input.decision_id) {
          throw new Error("Observation replay supplied a different Decision ID.");
        }
        return {
          kind: "refreshed",
          case_ref: { model: "GranotBookingReconciliationCase", id: String(existing._id) },
          outcome: "linked",
          reason_code: "booking_case_refreshed",
          mode: existing.mode,
          case_revision: existing.case_revision,
          evidence_revision: existing.evidence_revision,
          normalized_job_no: existing.normalized_job_no,
          booking_action: caseBookingAction(current),
          payload_event_type_raw: current.payload_event_type_raw,
          replayed: true,
        };
      }
      row = await store.refreshCase(
        {
          case_id: existing._id,
          evidence,
          observed_context,
          suggested_lead,
          suggestion_changed: !suggestionEquals(existing.suggested_lead, suggested_lead),
          priority_pairing,
        },
        session,
      );
      effect = "booking_case_refreshed";
    } else {
      const sequence = (await store.findMaxSequence(current.normalized_job_no!, session)) + 1;
      const caseId = new mongoose.Types.ObjectId();
      row = await store.insertCase(
        {
          _id: caseId,
          normalized_job_no: current.normalized_job_no!,
          job_no_snapshot: current.job_no_snapshot!,
          action_kind: "booked",
          sequence_number: sequence,
          mode: classification.mode,
          state: "open",
          case_revision: 1,
          evidence_revision: 1,
          source_scope: classification.mode !== "create_referral_booking" && prepared.source_scope
            ? {
                granot_crm_source_id: prepared.source_scope.granot_crm_source_id,
                lead_source_company: prepared.source_scope.lead_source_company,
                source_granularity_id: prepared.source_scope.source_granularity_id,
              }
            : undefined,
          deterministic_booking_id: classification.deterministic_booking_id
            ? toObjectId(classification.deterministic_booking_id)
            : undefined,
          record_link_id: current.record_link_id
            ? toObjectId(current.record_link_id)
            : undefined,
          evidence: [evidence],
          observed_context,
          suggested_lead,
          priority_pairing,
          opened_at: prepared.decided_at,
          last_evidence_at: current.captured_at,
        },
        session,
      );
      effect = "booking_case_opened";
    }

    const caseRef = {
      model: "GranotBookingReconciliationCase" as const,
      id: String(row._id),
    };
    await store.insertDecision(
      decisionDocument(toObjectId(input.decision_id), prepared, {
        outcome: "linked",
        reason_code: effect,
        target: caseRef,
        effects: [{ kind: effect, ref: caseRef }],
      }),
      prepared.receipt_id,
      session,
    );
    return {
      kind: effect === "booking_case_opened" ? "opened" : "refreshed",
      case_ref: caseRef,
      outcome: "linked",
      reason_code: effect,
      mode: row.mode,
      case_revision: row.case_revision,
      evidence_revision: row.evidence_revision,
      normalized_job_no: row.normalized_job_no,
      booking_action: caseBookingAction(current),
      payload_event_type_raw: current.payload_event_type_raw,
    };
  });
}

/** Unit 29 owner commands reuse the production classifier/case store inside their existing transaction. */
export async function reconcileBookingCaseAfterDiscrepancy(input: {
  observation_id: string;
  decision_id: string;
  opened_at: Date;
  session: ClientSession;
}): Promise<{ model: "GranotBookingReconciliationCase"; id: string } | undefined> {
  const store = createMongoBookingReconciliationStore();
  const current = await store.loadCurrentContext(input.observation_id, input.session);
  const classification = classifyBookingReconciliation(current);
  if (classification.kind !== "case") return undefined;
  if (classification.evidence_action !== "booked" && classification.evidence_action !== "release") {
    throw new Error("Booking case after discrepancy requires actual Booked or Release evidence.");
  }
  const decision = await readCaseDecision(toObjectId(input.decision_id), input.session);
  const evidence: GranotBookingCaseEvidence = { observation_id: toObjectId(input.observation_id), decision_id: toObjectId(input.decision_id), captured_at: current.captured_at, action: classification.evidence_action };
  const storeForPairing = store;
  const priority_pairing = await computePersistedPriorityPairing(
    current,
    storeForPairing,
    input.session,
    input.opened_at,
  );
  const observed_context = observedContext(current);
  const suggestion = classification.mode === "create_referral_booking" ? undefined : toBookingLeadSuggestion(current.identity);
  const suggested_lead = suggestion ? { lead_ref: { model: suggestion.lead_ref.model, id: toObjectId(suggestion.lead_ref.id) }, confidence: suggestion.confidence, match_method: suggestion.match_method, reason_codes: suggestion.reason_codes } : undefined;
  const existing = await store.findOpenCase(current.normalized_job_no!, input.session);
  let row: GranotBookingReconciliationCaseDocument;
  if (existing) {
    row = existing.evidence.some((item) => String(item.observation_id) === input.observation_id)
      ? existing
      : await store.refreshCase({
        case_id: existing._id,
        evidence,
        observed_context,
        suggested_lead,
        suggestion_changed: !suggestionEquals(existing.suggested_lead, suggested_lead),
        priority_pairing,
      }, input.session);
  } else {
    const sequence = (await store.findMaxSequence(current.normalized_job_no!, input.session)) + 1;
    row = await store.insertCase({
      _id: new mongoose.Types.ObjectId(), normalized_job_no: current.normalized_job_no!, job_no_snapshot: current.job_no_snapshot!, action_kind: "booked", sequence_number: sequence,
      mode: classification.mode, state: "open", case_revision: 1, evidence_revision: 1,
      source_scope: classification.mode !== "create_referral_booking" && decision?.source_scope ? { ...decision.source_scope } : undefined,
      deterministic_booking_id: classification.deterministic_booking_id ? toObjectId(classification.deterministic_booking_id) : undefined,
      record_link_id: current.record_link_id ? toObjectId(current.record_link_id) : undefined,
      evidence: [evidence], observed_context, suggested_lead, priority_pairing, opened_at: input.opened_at, last_evidence_at: current.captured_at,
    }, input.session);
  }
  return { model: "GranotBookingReconciliationCase", id: String(row._id) };
}

export function createMongoBookingReconciliationStore(): BookingReconciliationPersistenceStore {
  return {
    withTransaction,
    async loadCurrentContext(observationId, session) {
      const observation = await readCaseObservation(toObjectId(observationId), session);
      if (!observation) throw new Error("Granot Observation was not found for Booking reconciliation.");

      const policy = await resolveSourcePolicy(
        {
          source_label: observation.normalized_source_label ?? observation.source_label_raw ?? "",
          origin_state: observation.move?.origin?.state,
          destination_state: observation.move?.destination?.state,
          provider_type: observation.provider_context?.type_raw,
        },
        createMongoSourcePolicyStore(session),
      );
      const policySnapshot = policy.snapshot ?? {
        granot_crm_source_id: "",
        lifecycle_disposition: "deferred" as const,
        lead_created_policy: "observation_only" as const,
        operational_enabled: false,
        lifecycle_enabled: false,
        source_company_active: false,
        source_granularity_active: false,
      };
      const identity = await resolveLeadIdentity(
        {
          observation: {
            identity: observation.identity,
            contact: {
              normalized_phone: observation.contact?.normalized_phone,
              normalized_email: observation.contact?.normalized_email,
            },
            agent_identity: observation.agent_identity,
            provider_context: observation.provider_context,
          },
          policy: policySnapshot,
          policy_failure: policy.ok
            ? undefined
            : { outcome: policy.outcome, reason: policy.reason },
        },
        createMongoLeadIdentityStore(session),
      );

      const normalizedJobNo = observation.identity?.normalized_job_no;
      const recordLink = normalizedJobNo
        ? await getGranotRecordLinkModel()
            .findOne({ provider: "granot", normalized_job_no: normalizedJobNo, state: "active" })
            .session(session)
            .select({ _id: 1 })
            .lean()
            .exec()
        : null;
      const bookingRef = identity.booking_context?.booking;
      const bookingAction = observation.booking_action?.normalized;
      // Form–Call sibling pair (Owner 2026-12-19): the Form's own job A is covered by the Booking filed
      // under job B (`linked_job_nos`). Booked or Release on job A reviews that Booking, never a second sale.
      const bookingRow = bookingRef
        ? await BookedLead.findById(bookingRef.id).session(session).lean().exec()
        : normalizedJobNo && (bookingAction === "booked" || bookingAction === "release")
          ? await findBookingCoveringLinkedJob(normalizedJobNo, session)
          : null;
      let booking: BookingReconciliationCurrentContext["booking"];
      if (bookingRow) {
        const row = bookingRow;
        const cancellation = await CancelledLead.findOne({ booked_lead: row._id })
          .session(session)
          .select({ _id: 1 })
          .lean()
          .exec();
        const officialCancellation = Boolean(row.cancelled) || Boolean(cancellation);
        const hasLead = Boolean(row.lead_ref && row.lead_model);
        const employeeCase = !hasLead && row.is_referral_booking !== true
          ? await BookingLeadReconciliationCase.findOne({ booking: row._id })
              .sort({ updatedAt: -1 })
              .session(session)
              .select({ _id: 1 })
              .lean()
              .exec()
          : null;
        booking = {
          id: String(row._id),
          has_lead: hasLead,
          officially_cancelled: officialCancellation,
          referral: row.is_referral_booking === true,
          cancellation_id: cancellation ? String(cancellation._id) : undefined,
          employee_reconciliation_case_id: employeeCase ? String(employeeCase._id) : undefined,
          ...(row.booking_origin === "employee_booking" ? { booking_origin: "employee_booking" as const } : {}),
        };
      }

      return {
        observation_id: String(observation._id),
        receipt_id: String(observation.receipt_id),
        captured_at: new Date(observation.captured_at),
        normalized_job_no: normalizedJobNo,
        job_no_snapshot: observation.identity?.job_no_raw ?? normalizedJobNo,
        priority: observation.priority,
        booking_action: observation.booking_action?.normalized,
        payload_event_type_raw: observation.payload_event_type_raw,
        lifecycle_disposition: policySnapshot.lifecycle_disposition,
        reviewed_source_policy:
          policySnapshot.granot_crm_source_id && policySnapshot.lifecycle_policy_version
            ? {
                granot_crm_source_id: policySnapshot.granot_crm_source_id,
                disposition: policySnapshot.lifecycle_disposition,
                policy_version: policySnapshot.lifecycle_policy_version,
              }
            : undefined,
        identity,
        record_link_id: recordLink ? String(recordLink._id) : undefined,
        booking,
        observed_context: observationToObservedContext(observation),
      };
    },
    async findOpenCase(normalizedJobNo, session) {
      return getGranotBookingReconciliationCaseModel()
        .findOne({ normalized_job_no: normalizedJobNo, action_kind: "booked", state: "open" })
        .session(session)
        .lean()
        .exec();
    },
    async findMaxSequence(normalizedJobNo, session) {
      const row = await getGranotBookingReconciliationCaseModel()
        .findOne({ normalized_job_no: normalizedJobNo, action_kind: "booked" })
        .sort({ sequence_number: -1 })
        .session(session)
        .select({ sequence_number: 1 })
        .lean()
        .exec();
      return row?.sequence_number ?? 0;
    },
    async insertCase(row, session) {
      for (const item of row.evidence) await preserveCaseEvidence(item.observation_id, item.decision_id, session);
      const [created] = await getGranotBookingReconciliationCaseModel().create([row], { session });
      if (!created) throw new Error("Granot Booking reconciliation case insert returned no row.");
      return created.toObject() as GranotBookingReconciliationCaseDocument;
    },
    async refreshCase(input, session) {
      const increments: Record<string, number> = { evidence_revision: 1 };
      if (input.suggestion_changed) increments.case_revision = 1;
      const set: Record<string, unknown> = {
        observed_context: input.observed_context,
        last_evidence_at: input.evidence.captured_at,
      };
      if (input.priority_pairing) set.priority_pairing = input.priority_pairing;
      if (input.suggested_lead) set.suggested_lead = input.suggested_lead;
      const unset = input.suggested_lead ? undefined : { suggested_lead: 1 };
      const updated = await getGranotBookingReconciliationCaseModel()
        .findOneAndUpdate(
          {
            _id: input.case_id,
            state: "open",
            "evidence.observation_id": { $ne: input.evidence.observation_id },
          },
          {
            $push: { evidence: input.evidence },
            $set: set,
            $inc: increments,
            ...(unset ? { $unset: unset } : {}),
          },
          { session, returnDocument: "after", runValidators: true },
        )
        .lean()
        .exec();
      if (updated) {
        await preserveCaseEvidence(input.evidence.observation_id, input.evidence.decision_id, session);
        return updated;
      }
      const replay = await getGranotBookingReconciliationCaseModel()
        .findOne({ _id: input.case_id, state: "open" })
        .session(session)
        .lean()
        .exec();
      if (!replay) throw new Error("Resolved Booking reconciliation case cannot be refreshed.");
      return replay;
    },
    async insertDecision(decision, receiptId, session) {
      await getSynchronizationDecisionModel().create([decision], { session });
      if (decision.target?.model === "GranotBookingReconciliationCase") await preserveCaseDecision(decision, session);
      await pointReceiptToDecision(receiptId, decision._id, session);
    },
    async listJobObservations(normalizedJobNo, session) {
      return readPairingObservations([normalizedJobNo], session);
    },
    async findDecision(observationId, attempt, session) {
      return getSynchronizationDecisionModel()
        .findOne({ observation_id: observationId, attempt })
        .session(session)
        .lean()
        .exec();
    },
    async countOpenCasesByMode(session) {
      const rows = await getGranotBookingReconciliationCaseModel().aggregate<{
        _id: string;
        count: number;
      }>([
        { $match: { state: "open", action_kind: "booked" } },
        { $group: { _id: "$mode", count: { $sum: 1 } } },
      ]).session(session ?? null);
      return rows.map((row) => ({ mode: row._id, count: row.count }));
    },
  };
}

export function isBookingCandidateRefreshEligible(
  openedAt: Date,
  now = new Date(),
): boolean {
  const age = now.getTime() - openedAt.getTime();
  return age >= 0 && age <= 24 * 60 * 60 * 1000;
}

export function projectBookingLeadCandidates(
  identity: LeadIdentityResult,
): BookingLeadCandidateProjection[] {
  const suggested = toBookingLeadSuggestion(identity);
  const rows = identity.candidates.flatMap((candidate) => {
    if (!isLeadEntityRef(candidate.target)) return [];
    if (
      candidate.reason_codes.includes("duplicate_form_lead_ineligible") ||
      candidate.reason_codes.includes("bad_form_lead_priority_only")
    ) {
      return [];
    }
    const matchMethod = canonicalCandidateMatchMethod(candidate.reason_codes);
    if (!matchMethod) return [];
    return [{
      lead_ref: candidate.target,
      confidence: matchMethod === "source_scoped_contact" ? "medium" as const : "high" as const,
      match_method: matchMethod,
      reason_codes: candidate.reason_codes,
      suggested:
        suggested?.lead_ref.model === candidate.target.model &&
        suggested.lead_ref.id === candidate.target.id,
    }];
  });
  if (
    suggested &&
    !rows.some((row) =>
      row.lead_ref.model === suggested.lead_ref.model && row.lead_ref.id === suggested.lead_ref.id)
  ) {
    rows.unshift({ ...suggested, suggested: true });
  }
  return rows.filter(
    (row, index) =>
      rows.findIndex(
        (candidate) =>
          candidate.lead_ref.model === row.lead_ref.model &&
          candidate.lead_ref.id === row.lead_ref.id,
      ) === index,
  );
}

export async function searchBookingLeadCandidates(
  input: { observation_id: string; opened_at: Date; now?: Date },
  store: BookingReconciliationPersistenceStore = createMongoBookingReconciliationStore(),
): Promise<BookingLeadCandidateProjection[]> {
  if (!isBookingCandidateRefreshEligible(input.opened_at, input.now)) return [];
  return store.withTransaction(async (session) => {
    const current = await store.loadCurrentContext(input.observation_id, session);
    return projectBookingLeadCandidates(current.identity);
  });
}

export function projectBookingCandidateBrowserPolicy(input: {
  lead_ref: { model: LeadModel; id: string };
  lead_normalized_job_no?: string;
  lead_source_company?: string;
  lead_source_granularity_id?: string;
  case_normalized_job_no: string;
  case_source_scope?: { lead_source_company: string; source_granularity_id: string };
  canonical_candidates: BookingLeadCandidateProjection[];
}): BookingCandidateBrowserPolicy {
  const canonical = input.canonical_candidates.find(
    (candidate) => candidate.lead_ref.model === input.lead_ref.model &&
      candidate.lead_ref.id === input.lead_ref.id,
  );
  const inSourceScope = Boolean(input.case_source_scope) &&
    input.lead_source_company === input.case_source_scope?.lead_source_company &&
    input.lead_source_granularity_id === input.case_source_scope?.source_granularity_id;
  if (canonical) {
    return {
      confidence: canonical.confidence,
      match_method: canonical.match_method,
      reason_codes: canonical.reason_codes,
      in_source_scope: inSourceScope,
      suggested: canonical.suggested,
      requires_override_reason: !inSourceScope,
    };
  }
  const exactJob = Boolean(input.lead_normalized_job_no) &&
    input.lead_normalized_job_no === input.case_normalized_job_no;
  return {
    confidence: exactJob ? "high" : "medium",
    match_method: exactJob
      ? input.lead_ref.model === "CallLead" ? "call_job_no_exact" : "form_ref_no_exact"
      : "source_scoped_contact",
    reason_codes: [exactJob ? "candidate_job_compatible" : "candidate_browse_match"],
    in_source_scope: inSourceScope,
    suggested: false,
    requires_override_reason: !inSourceScope,
  };
}

function canonicalCandidateMatchMethod(
  reasonCodes: readonly string[],
): SynchronizationMatchMethod | undefined {
  return reasonCodes.find((reason): reason is SynchronizationMatchMethod =>
    [
      "granot_record_link",
      "form_ref_no_exact",
      "form_mongo_id_compatibility",
      "call_job_no_exact",
      "booking_job_no_exact",
      "source_scoped_contact",
    ].includes(reason),
  );
}

function isRetryableBookingCaseRace(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? (error as { code?: number }).code : undefined;
  if (code === 11000 || code === 112) return true;
  return (
    "hasErrorLabel" in error &&
    typeof (error as { hasErrorLabel?: unknown }).hasErrorLabel === "function" &&
    (error as { hasErrorLabel(label: string): boolean }).hasErrorLabel(
      "TransientTransactionError",
    )
  );
}

function maskLifecycleId(value: string): string {
  return value.length <= 10 ? "***" : `${value.slice(0, 6)}...${value.slice(-4)}`;
}

function observationToObservedContext(observation: {
  contact?: { first_name?: string; last_name?: string; display_name?: string; phone_raw?: string; email_raw?: string };
  move?: { move_date?: Date; estimated_cubic_feet?: number };
  display_money?: { estimate?: { raw: string }; payment?: { raw: string }; balance?: { raw: string } };
  priority?: { canonical?: string };
  agent_identity?: { user_raw?: string; rep_raw?: string };
}): GranotBookingReconciliationCaseDocument["observed_context"] {
  const joinedName = [observation.contact?.first_name, observation.contact?.last_name]
    .filter(Boolean)
    .join(" ");
  const contactName = (observation.contact?.display_name ?? joinedName) || undefined;
  const contact = contactName || observation.contact?.phone_raw || observation.contact?.email_raw
    ? {
        name: contactName,
        phone_number: observation.contact?.phone_raw,
        email: observation.contact?.email_raw,
      }
    : undefined;
  return {
    contact,
    move_date: observation.move?.move_date,
    estimated_cubic_feet: observation.move?.estimated_cubic_feet,
    estimate: observation.display_money?.estimate?.raw,
    payment: observation.display_money?.payment?.raw,
    balance: observation.display_money?.balance?.raw,
    granot_priority: observation.priority?.canonical,
    granot_username: observation.agent_identity?.user_raw ?? observation.agent_identity?.rep_raw,
  };
}

function suggestionEquals(
  left: GranotBookingReconciliationCaseDocument["suggested_lead"] | undefined,
  right: GranotBookingReconciliationCaseDocument["suggested_lead"] | undefined,
): boolean {
  if (!left || !right) return left == null && right == null;
  return (
    left.lead_ref.model === right.lead_ref.model &&
    String(left.lead_ref.id) === String(right.lead_ref.id) &&
    left.confidence === right.confidence &&
    left.match_method === right.match_method &&
    JSON.stringify(left.reason_codes) === JSON.stringify(right.reason_codes)
  );
}

function assertPreparedInput(
  input: { observation_id: string; decision_id: string },
  prepared: PreparedBookingReconciliationDecision,
): void {
  if (!mongoose.isValidObjectId(input.observation_id) || !mongoose.isValidObjectId(input.decision_id)) {
    throw new Error("Booking reconciliation requires valid Observation and Decision IDs.");
  }
  if (String(prepared.observation_id) !== input.observation_id) {
    throw new Error("Prepared Decision does not belong to the requested Observation.");
  }
}

function decisionDocument(
  id: mongoose.Types.ObjectId,
  prepared: PreparedBookingReconciliationDecision,
  override: Partial<SynchronizationDecisionDocument> = {},
): SynchronizationDecisionDocument {
  return {
    _id: id,
    observation_id: prepared.observation_id,
    attempt: prepared.attempt,
    execution_mode: prepared.execution_mode,
    outcome: prepared.outcome,
    reason_code: prepared.reason_code,
    match_method: prepared.match_method,
    source_scope: prepared.source_scope,
    source_policy: prepared.source_policy,
    candidates: prepared.candidates,
    evaluated_gates: prepared.evaluated_gates,
    effects: prepared.effects,
    decided_at: prepared.decided_at,
    ...override,
  };
}

function observedContext(
  current: BookingReconciliationCurrentContext,
): GranotBookingReconciliationCaseDocument["observed_context"] {
  return current.observed_context ?? {};
}

function creatingBookedFromContext(
  current: BookingReconciliationCurrentContext,
): Pick<
  GranotObservationDocument,
  | "_id"
  | "receipt_id"
  | "captured_at"
  | "route_event_class"
  | "payload_event_type_raw"
  | "priority"
  | "identity"
  | "booking_action"
> {
  return {
    _id: toObjectId(current.observation_id),
    receipt_id: toObjectId(current.receipt_id),
    captured_at: current.captured_at,
    route_event_class: current.booking_action === "booked" ? "booking_status_changed" : undefined,
    identity: { normalized_job_no: current.normalized_job_no },
    priority: current.priority,
    booking_action: { normalized: current.booking_action },
  };
}

function toPersistedPriorityPairing(
  pairing: BookingPriorityPairing,
  computedAt: Date,
): NonNullable<GranotBookingReconciliationCaseDocument["priority_pairing"]> {
  return {
    pairing: pairing.pairing,
    creating_booked_observation_id: toObjectId(pairing.creating_booked.observation_id),
    creating_booked_priority_canonical: pairing.creating_booked.priority_canonical,
    creating_booked_priority_valid: pairing.creating_booked.priority_valid,
    creating_booked_priority_is_5: pairing.creating_booked.priority_is_5,
    preceding_priority_5_observation_id: pairing.preceding_priority_5
      ? toObjectId(pairing.preceding_priority_5.observation_id)
      : undefined,
    preceding_priority_5_captured_at: pairing.preceding_priority_5?.captured_at,
    computed_at: computedAt,
  };
}

async function computePersistedPriorityPairing(
  current: BookingReconciliationCurrentContext,
  store: BookingReconciliationPersistenceStore,
  session: ClientSession,
  computedAt: Date,
): Promise<GranotBookingReconciliationCaseDocument["priority_pairing"] | undefined> {
  if (current.booking_action !== "booked") {
    return undefined;
  }
  const jobObservations = store.listJobObservations
    ? await store.listJobObservations(current.normalized_job_no!, session)
    : [];
  const creating = creatingBookedFromContext(current);
  const pairing = projectBookingPriorityPairing({
    creating_booked: creating,
    job_observations: [
      ...jobObservations.filter((row) => String(row._id) !== current.observation_id),
      creating,
    ],
  });
  return toPersistedPriorityPairing(pairing, computedAt);
}

export function classifyBookingReconciliation(
  context: BookingReconciliationCurrentContext,
): BookingReconciliationClassification {
  if (!context.normalized_job_no || !context.job_no_snapshot) {
    return { kind: "none", reason: "missing_job_number" };
  }

  const evidence_action = context.booking_action;
  const actualBooked = evidence_action === "booked";
  const actualRelease = evidence_action === "release";
  const actualBookingAction = actualBooked || actualRelease;

  if (!actualBookingAction || !evidence_action) {
    return { kind: "none", reason: "not_booking_evidence" };
  }

  const booking = context.booking;
  if (booking?.officially_cancelled) {
    if (actualRelease) {
      return {
        kind: "already_current",
        reason_code: "booking_already_cancelled",
        booking_id: booking.id,
        cancellation_id: booking.cancellation_id,
      };
    }
    return {
      kind: "booking_discrepancy_required",
      reason_code: "booked_after_official_cancellation",
    };
  }
  if (context.lifecycle_disposition === "referral_booking") {
    if (booking) {
      return booking.referral
        ? {
            kind: "case",
            mode: "review_existing_booking",
            evidence_action,
            deterministic_booking_id: booking.id,
          }
        : {
            kind: "booking_discrepancy_required",
            reason_code: "booked_booking_lead_conflict",
          };
    }
    return {
      kind: "case",
      mode: "create_referral_booking",
      evidence_action,
    };
  }
  if (booking?.referral) {
    return {
      kind: "booking_discrepancy_required",
      reason_code: "booked_booking_lead_conflict",
    };
  }
  if (booking && !booking.has_lead) {
    if (booking.booking_origin === "employee_booking") {
      return booking.employee_reconciliation_case_id
        ? {
            kind: "employee_booking_lead_reconciliation",
            case_id: booking.employee_reconciliation_case_id,
          }
        : { kind: "none", reason: "employee_reconciliation_missing" };
    }
    if (booking.employee_reconciliation_case_id) {
      return {
        kind: "employee_booking_lead_reconciliation",
        case_id: booking.employee_reconciliation_case_id,
      };
    }
    return {
      kind: "case",
      mode: "review_existing_booking",
      evidence_action,
      deterministic_booking_id: booking.id,
    };
  }
  if (context.identity.outcome === "conflict") {
    const reason_code = actualRelease
      ? releaseDiscrepancyReason(context.identity.reason_code)
      : discrepancyReason(context.identity.reason_code);
    if (!reason_code) {
      return { kind: "none", reason: "not_booking_evidence" };
    }
    return {
      kind: "booking_discrepancy_required",
      reason_code,
    };
  }

  return booking
    ? {
        kind: "case",
        mode: "review_existing_booking",
        evidence_action,
        deterministic_booking_id: booking.id,
      }
    : {
        kind: "case",
        mode: "create_missing_booking",
        evidence_action,
      };
}

export function toBookingLeadSuggestion(
  identity: LeadIdentityResult,
): BookingLeadSuggestion | undefined {
  const target = identity.target;
  if (
    !target ||
    !isLeadEntityRef(target) ||
    identity.target_eligibility !== "full" ||
    identity.outcome === "ambiguous" ||
    identity.outcome === "conflict" ||
    !identity.match_method
  ) {
    return undefined;
  }
  return {
    lead_ref: target,
    confidence: identity.match_method === "source_scoped_contact" ? "medium" : "high",
    match_method: identity.match_method,
    reason_codes: identity.candidates.find(
      (candidate) =>
        candidate.target.model === target.model &&
        candidate.target.id === target.id,
    )?.reason_codes ?? [identity.reason_code],
  };
}

function isLeadEntityRef(target: EntityRef): target is EntityRef & { model: LeadModel } {
  return target.model === "FormLead" || target.model === "CallLead";
}

function discrepancyReason(reason: string): GranotDiscrepancyReasonCode {
  if (reason === "job_number_conflict") return "booked_job_number_conflict";
  if (reason === "source_scope_conflict") return "booked_source_scope_conflict";
  if (reason === "record_link_conflict") return "booked_record_link_conflict";
  return "booked_booking_lead_conflict";
}

function releaseDiscrepancyReason(reason: string): GranotDiscrepancyReasonCode | undefined {
  if (reason === "record_link_conflict") return "release_record_link_conflict";
  if (reason === "job_number_conflict") return "release_job_number_conflict";
  if (reason === "source_scope_conflict") return "release_source_scope_conflict";
  return undefined;
}
