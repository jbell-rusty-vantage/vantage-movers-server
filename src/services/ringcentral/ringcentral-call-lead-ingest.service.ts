import { logger } from "../../logger";
import { withTransaction } from "../../db";
import {
  beginRingCentralCallLeadIngestion,
  completeCallLeadIngestion,
  ingestRingCentralCallLead,
  type CreateRingCentralCallLeadInput,
} from "../leads/callLead.service";
import type { RingCentralRouteResolution } from "../operationsRegistry";
import type { SourceCompany } from "../../config/domain";
import { classifyRingCentralCallLeadDuplicate } from "./ringcentral-duplicate-guard";
import { resolveRingCentralLeadWriteMode } from "./ringcentral-config";
import {
  findProcessedCall,
  assertProcessedCallIdentityIndexes,
  RINGCENTRAL_PROCESSED_CALL_TERMINAL_STATUSES,
  upsertProcessedCall,
  type RingCentralProcessedCallStatus,
} from "./processed-calls-store";
import { insertShadowCallLead } from "./shadow-call-leads-store";
import { persistRingCentralFinalCallLogResult } from "../domainCommands/ringcentralFinalResult";

/**
 * The single, path-agnostic descriptor of a call that has qualified as a
 * lead. Both the webhook session aggregator and the Call Log cron build one
 * of these and hand it to `ingestRingCentralQualifiedCall`, so duplicate
 * rules, idempotency, and the create/shadow/dry-run decision are identical no
 * matter which strategy produced it.
 */
export type RingCentralQualifiedCall = {
  ingestionSource: "webhook" | "call_log_sync";
  telephonySessionId: string | null;
  sessionId: string | null;
  partyId: string | null;
  callLogId: string | null;
  sourceCompany: string;
  sourceLabel: string | null;
  routeResolution: RingCentralRouteResolution;
  callerPhoneNumber: string;
  callerName: string | null;
  targetPhoneNumber: string;
  targetName: string | null;
  answeredAt: Date | null;
  terminalAt: Date | null;
  startTime: Date | null;
  durationSeconds: number;
  qualificationReason: string;
  /** Set only by the final Detailed Call Log vetter, including webhook lookups. */
  finalCallLogResult?: {
    result: string;
    observedAt: Date;
    callLogId: string | null;
    answered: boolean;
  };
};

export type RingCentralIngestAction =
  | "lead_created"
  | "lead_created_duplicate"
  | "shadow_recorded"
  | "dry_run"
  | "skipped_already_processed";

export type RingCentralIngestResult = {
  action: RingCentralIngestAction;
  duplicate: boolean;
  duplicateReason: string | null;
  callLeadId: string | null;
  telephonySessionId: string | null;
  callLogId: string | null;
};

export type RingCentralIngestDependencies = {
  findProcessedCall: typeof findProcessedCall;
  persistFinalResult: typeof persistRingCentralFinalCallLogResult;
  classifyDuplicate: typeof classifyRingCentralCallLeadDuplicate;
  resolveWriteMode: typeof resolveRingCentralLeadWriteMode;
  assertIdentityIndexes: typeof assertProcessedCallIdentityIndexes;
  createLead: (
    input: CreateRingCentralCallLeadInput,
  ) => Promise<{ _id: { toString(): string } }>;
  insertShadow: typeof insertShadowCallLead;
  upsertProcessedCall: typeof upsertProcessedCall;
  /** Diagnostic log sink; tests inject a silent one. */
  recordEvent: (entry: RingCentralIngestLogEntry) => unknown;
};

export type RingCentralIngestLogEntry = {
  level: "info" | "warn";
  eventKey: string;
  workflow: string;
  fields: Record<string, unknown>;
};

function logRingCentralIngestEvent(entry: RingCentralIngestLogEntry): void {
  logger[entry.level]({ msg: entry.eventKey, workflow: entry.workflow, ...entry.fields });
}

const defaultIngestDependencies: RingCentralIngestDependencies = {
  findProcessedCall,
  persistFinalResult: persistRingCentralFinalCallLogResult,
  classifyDuplicate: classifyRingCentralCallLeadDuplicate,
  resolveWriteMode: resolveRingCentralLeadWriteMode,
  assertIdentityIndexes: assertProcessedCallIdentityIndexes,
  createLead: ingestRingCentralCallLead,
  insertShadow: insertShadowCallLead,
  upsertProcessedCall,
  recordEvent: logRingCentralIngestEvent,
};

/**
 * Materializes a qualified call into a lead according to the current env
 * posture. Order of operations:
 *
 *   1. Idempotency — if this session/call-log was already turned into a lead,
 *      skip (cross-path safe).
 *   2. Duplicate classification — same caller + source within the window?
 *   3. Write — create real lead, shadow lead, or dry-run, per env flags.
 *   4. Ledger — record the outcome in `ringcentral_processed_calls`.
 *
 * Never throws on the happy path failing to create a lead due to a race; the
 * unique session index + processed-calls ledger absorb double attempts.
 */
export async function ingestRingCentralQualifiedCall(
  call: RingCentralQualifiedCall,
  now: Date = new Date(),
  dependencies: Partial<RingCentralIngestDependencies> = {},
): Promise<RingCentralIngestResult> {
  const deps = { ...defaultIngestDependencies, ...dependencies };
  const existing = await deps.findProcessedCall({
    telephonySessionId: call.telephonySessionId,
    sessionId: call.sessionId,
    callLogId: call.callLogId,
  });

  if (existing && isTerminal(existing)) {
    if (existing.callLeadId && call.finalCallLogResult && deps.resolveWriteMode() === "create") {
      await deps.persistFinalResult(call, existing.callLeadId);
    }
    logger.info({
      msg: "ringcentral.ingest.skipped_already_processed",
      telephonySessionId: call.telephonySessionId,
      callLogId: call.callLogId,
      previousStatus: existing.status,
      ingestionSource: call.ingestionSource,
      sourceCompany: call.sourceCompany,
      callLeadId: existing.callLeadId,
    });
    return {
      action: "skipped_already_processed",
      duplicate: existing.duplicate,
      duplicateReason: existing.duplicateReason,
      callLeadId: existing.callLeadId,
      telephonySessionId: call.telephonySessionId,
      callLogId: call.callLogId,
    };
  }

  const writeMode = deps.resolveWriteMode();
  // Two concurrent attempts at one call are absorbed only by the ledger's unique identity indexes.
  if (writeMode === "create") await deps.assertIdentityIndexes();

  const callTimestamp = call.startTime ?? call.answeredAt ?? now;
  const duplicate = await deps.classifyDuplicate({
    sourceCompany: call.sourceCompany as SourceCompany,
    leadSourceCompany: call.routeResolution.company_id,
    sourceGranularityId: call.routeResolution.granularity_id,
    callerPhoneNumber: call.callerPhoneNumber,
    telephonySessionId: call.telephonySessionId,
    sessionId: call.sessionId,
    callLogId: call.callLogId,
    callTimestamp,
  });

  let action: RingCentralIngestAction;
  let status: RingCentralProcessedCallStatus;
  let callLeadId: string | null = null;

  if (writeMode === "create") {
    const createInput: CreateRingCentralCallLeadInput = {
      source_company: call.sourceCompany as SourceCompany,
      source_resolution: call.routeResolution,
      phone_number: call.callerPhoneNumber,
      duration: call.durationSeconds,
      start_time: call.answeredAt ?? call.startTime,
      end_time: call.terminalAt,
      timestamp: callTimestamp,
      duplicate: duplicate.isDuplicate,
      ringcentral: {
        telephony_session_id: call.telephonySessionId,
        session_id: call.sessionId,
        party_id: call.partyId,
        call_log_id: call.callLogId,
        source_label: call.sourceLabel,
        ingestion_source: call.ingestionSource,
        qualification_reason: call.qualificationReason,
        start_time: call.startTime,
        ...(call.finalCallLogResult ? {
          final_result: call.finalCallLogResult.result,
          final_result_observed_at: call.finalCallLogResult.observedAt,
          final_result_call_log_id: call.finalCallLogResult.callLogId,
          final_result_answered: call.finalCallLogResult.answered,
        } : {}),
        answered_at: call.answeredAt,
        terminal_at: call.terminalAt,
        duration_seconds: call.durationSeconds,
        route_id: call.routeResolution.route_id,
        route_assignment_id: call.routeResolution.assignment_id,
        target_phone_number: call.routeResolution.normalized_target_number,
      },
    };
    if (dependencies.createLead) {
      const lead = await deps.createLead(createInput);
      callLeadId = lead._id.toString();
    } else {
      try {
        const pending = await withTransaction(async (session) => {
          // A transaction retried after losing to another worker must see that worker's lead, not bill a second one.
          const raced = await deps.findProcessedCall({
            telephonySessionId: call.telephonySessionId,
            sessionId: call.sessionId,
            callLogId: call.callLogId,
            session,
          });
          if (raced && isTerminal(raced)) return null;
          const created = await beginRingCentralCallLeadIngestion(
            createInput,
            { session, now },
          );
          await deps.upsertProcessedCall({
            provider: "ringcentral",
            telephonySessionId: call.telephonySessionId,
            sessionId: call.sessionId,
            callLogId: call.callLogId,
            ingestionSource: call.ingestionSource,
            status: duplicate.isDuplicate
              ? "lead_created_duplicate"
              : "lead_created",
            duplicate: duplicate.isDuplicate,
            duplicateReason: duplicate.reason,
            sourceCompany: call.sourceCompany as SourceCompany,
            sourceLabel: call.sourceLabel,
            callerPhoneNumber: call.callerPhoneNumber,
            durationSeconds: call.durationSeconds,
            qualificationReason: call.qualificationReason,
            callLeadId: created.lead._id.toString(),
            now,
            session,
          });
          return created;
        });
        if (!pending) return ingestRingCentralQualifiedCall(call, now, dependencies);
        callLeadId = pending.lead._id.toString();
        await completeCallLeadIngestion(pending);
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        const raced = await deps.findProcessedCall({
          telephonySessionId: call.telephonySessionId,
          sessionId: call.sessionId,
          callLogId: call.callLogId,
        });
        const racedLeadId = call.finalCallLogResult
          ? await deps.persistFinalResult(call, raced?.callLeadId)
          : null;
        if (!raced && !racedLeadId) throw error;
        return {
          action: "skipped_already_processed",
          duplicate: raced?.duplicate ?? duplicate.isDuplicate,
          duplicateReason: raced?.duplicateReason ?? duplicate.reason,
          callLeadId: raced?.callLeadId ?? racedLeadId,
          telephonySessionId: call.telephonySessionId,
          callLogId: call.callLogId,
        };
      }
    }
    action = duplicate.isDuplicate ? "lead_created_duplicate" : "lead_created";
    status = action;
  } else if (writeMode === "shadow") {
    await deps.insertShadow({
      telephonySessionId: call.telephonySessionId,
      sessionId: call.sessionId,
      callLogId: call.callLogId,
      ingestionSource: call.ingestionSource,
      sourceCompany: call.sourceCompany as SourceCompany,
      sourceLabel: call.sourceLabel,
      callerPhoneNumber: call.callerPhoneNumber,
      callerName: call.callerName,
      targetPhoneNumber: call.targetPhoneNumber,
      duration: call.durationSeconds,
      answeredAt: call.answeredAt,
      terminalAt: call.terminalAt,
      duplicate: duplicate.isDuplicate,
      qualificationReason: call.qualificationReason,
      now,
    });
    action = "shadow_recorded";
    status = "shadow_recorded";
  } else {
    action = "dry_run";
    status = "dry_run";
  }

  if (writeMode !== "create" || dependencies.createLead) {
    await deps.upsertProcessedCall({
      provider: "ringcentral",
      telephonySessionId: call.telephonySessionId,
      sessionId: call.sessionId,
      callLogId: call.callLogId,
      ingestionSource: call.ingestionSource,
      status,
      duplicate: duplicate.isDuplicate,
      duplicateReason: duplicate.reason,
      sourceCompany: call.sourceCompany as SourceCompany,
      sourceLabel: call.sourceLabel,
      callerPhoneNumber: call.callerPhoneNumber,
      durationSeconds: call.durationSeconds,
      qualificationReason: call.qualificationReason,
      callLeadId,
      now,
    });
  }

  logger.info({
    msg: "ringcentral.ingest.processed",
    action,
    writeMode,
    duplicate: duplicate.isDuplicate,
    duplicateReason: duplicate.reason,
    ingestionSource: call.ingestionSource,
    telephonySessionId: call.telephonySessionId,
    callLogId: call.callLogId,
    sourceCompany: call.sourceCompany,
    durationSeconds: call.durationSeconds,
    callLeadId,
  });

  if (action === "lead_created" || action === "lead_created_duplicate") {
    const isDuplicateAction = action === "lead_created_duplicate";
    await deps.recordEvent({
      level: isDuplicateAction ? "warn" : "info",
      eventKey: isDuplicateAction
        ? "ringcentral.call_lead.duplicate_created"
        : "ringcentral.call_lead.created",
      workflow: "ringcentral_call_lead_ingest",
      fields: {
        source_company: call.sourceCompany,
        call_lead_id: callLeadId,
        telephonySessionId: call.telephonySessionId,
        callLogId: call.callLogId,
        ingestionSource: call.ingestionSource,
        duplicate: duplicate.isDuplicate,
        duplicateReason: duplicate.reason,
      },
    });
  }

  return {
    action,
    duplicate: duplicate.isDuplicate,
    duplicateReason: duplicate.reason,
    callLeadId,
    telephonySessionId: call.telephonySessionId,
    callLogId: call.callLogId,
  };
}

function isTerminal(processed: { status: RingCentralProcessedCallStatus }): boolean {
  return (RINGCENTRAL_PROCESSED_CALL_TERMINAL_STATUSES as readonly RingCentralProcessedCallStatus[]).includes(processed.status);
}

function isDuplicateKeyError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === 11000,
  );
}
