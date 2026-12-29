import type { ObservationChannel } from "../granotLifecycle/types";
import { recordSaveSheetSyncReplay } from "../sheetSync/saveSheetSyncCollector";
import type { DurableActor } from "../durableWork";

export type CommandOrigin =
  | "external_sheet_ingestion"
  | "vantage_admin"
  | "granot_lifecycle"
  | "ringcentral";

export type CanonicalCommandProvenance = {
  origin: CommandOrigin;
  run_id: string | null;
  source_receipt_id: string | null;
  source_connection_key: string | null;
  observation_id?: string | null;
  decision_id?: string | null;
  case_id?: string | null;
  discrepancy_id?: string | null;
  observation_channel?: ObservationChannel | null;
};

export type CanonicalCommandContext = {
  command_id: string;
  idempotency_key: string;
  payload_checksum: string;
  actor: DurableActor;
  initiator: DurableActor;
  provenance: CanonicalCommandProvenance;
};

export type CanonicalEntityReference = {
  model: string;
  id: string;
};

export type StoredCanonicalCommandResult = {
  status: "applied";
  entity_refs: readonly CanonicalEntityReference[];
  warnings: readonly string[];
};

export type CompatibilityCanonicalCommandResult = {
  status: "applied" | "already_applied";
  entity_refs: readonly CanonicalEntityReference[];
  warnings: readonly string[];
};

/** New executor semantics: stored/domain result is always `applied`. */
export type CanonicalCommandResult = StoredCanonicalCommandResult;

export type CanonicalCommandExecutionOutcome = {
  result: StoredCanonicalCommandResult;
  replayed: boolean;
};

export const VANTAGE_API_SECRET_ACTOR_ID = "vantage-api-secret";
export const VANTAGE_SCOPED_API_KEY_ACTOR_PREFIX = "vantage-scoped-api-key:";

export type CanonicalCommandOperationInput = {
  session: import("mongoose").ClientSession;
  now: Date;
  command_execution_id: import("mongoose").Types.ObjectId;
};

export type CanonicalCommandOperationEvidence = {
  entity_refs: Array<{ model: string; id: string }>;
  warnings?: string[];
};

export class DomainCommandIdempotencyConflictError extends Error {
  readonly code = "DOMAIN_COMMAND_IDEMPOTENCY_CONFLICT";

  constructor() {
    super(
      "The idempotency key has already been used with a different command payload.",
    );
    this.name = "DomainCommandIdempotencyConflictError";
  }
}

export class DomainCommandContextError extends Error {
  readonly code = "INVALID_DOMAIN_COMMAND_CONTEXT";

  constructor(message: string) {
    super(message);
    this.name = "DomainCommandContextError";
  }
}

export class DomainRevisionConflictError extends Error {
  readonly code = "DOMAIN_REVISION_CONFLICT";

  constructor(message = "The expected domain revision no longer matches.") {
    super(message);
    this.name = "DomainRevisionConflictError";
  }
}

export const GRANOT_LIFECYCLE_PROCESSOR_ACTOR_ID =
  "granot-lifecycle-processor";
export const GRANOT_LIFECYCLE_PROCESSOR_ACTOR_LABEL =
  "Granot Lifecycle Processor";
export const GRANOT_WEBHOOK_INITIATOR_ID = "granot-webhook";
export const GRANOT_ESTIMATES_CRON_ACTOR_ID = "granot-estimates-in-process-cron";
export const RINGCENTRAL_CALL_INGEST_ACTOR_ID = "ringcentral-call-ingest";

export const OWNER_COMMAND_IDEMPOTENCY_KEY_PATTERN =
  /^[\x21-\x7E]{8,200}$/;

export function assertOwnerCommandIdempotencyKey(value: string): void {
  if (value !== value.trim() || !OWNER_COMMAND_IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new DomainCommandContextError(
      "Idempotency-Key must be 8-200 printable characters with no leading or trailing whitespace.",
    );
  }
}

export function toCompatibilityCanonicalCommandResult(
  outcome: CanonicalCommandExecutionOutcome,
): CompatibilityCanonicalCommandResult {
  // A replay queues no sheet job; the save receipt names the jobs the original command queued.
  if (outcome.replayed) recordSaveSheetSyncReplay(outcome.result.entity_refs);
  return {
    status: outcome.replayed ? "already_applied" : "applied",
    entity_refs: outcome.result.entity_refs,
    warnings: outcome.result.warnings,
  };
}
