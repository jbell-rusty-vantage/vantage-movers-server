export type DurableCheckpoint = {
  version: number;
  phase: string;
  cursor: Record<string, string | number | boolean | null>;
  completed_units: number;
  updated_at: Date;
};

export type StructuredRunFailure = {
  code: string;
  class: "structural" | "row" | "provider" | "lease" | "cancelled";
  retryable: boolean;
  summary: string;
  phase: string;
  provider_status?: number;
};

export type LeaseToken = {
  scope: string;
  owner: string;
  epoch: number;
  leased_until: Date;
};

export type LeaseAcquireInput = {
  scope: string;
  owner: string;
  ttl_ms: number;
  now: Date;
};

export interface LeaseStore {
  acquire(input: LeaseAcquireInput): Promise<LeaseToken | null>;
  renew(input: {
    token: LeaseToken;
    ttl_ms: number;
    now: Date;
  }): Promise<LeaseToken | null>;
  release(input: { token: LeaseToken; now: Date }): Promise<boolean>;
  assertHeld(input: { token: LeaseToken; now: Date }): Promise<boolean>;
}

export type RunTransitionInput<TStatus extends string> = {
  run_id: string;
  expected_statuses: readonly TStatus[];
  next_status: TStatus;
  lease: LeaseToken;
  checkpoint?: DurableCheckpoint;
  counters?: Record<string, number>;
  failure?: StructuredRunFailure | null;
  now: Date;
};

export type RunTransitionResult =
  | { applied: true }
  | {
      applied: false;
      reason: "status_mismatch" | "lease_lost" | "run_missing";
    };

export interface DurableRunStore<TStatus extends string> {
  transition(input: RunTransitionInput<TStatus>): Promise<RunTransitionResult>;
}

export type DurableActor =
  | {
      actor_type: "owner" | "admin";
      actor_id: string;
      actor_label: string;
      actor_role: "owner" | "admin";
      request_id: string;
      origin: "vantage_admin" | "browser_extension";
    }
  | {
      actor_type: "system";
      actor_id: string;
      actor_label: string;
      actor_role: "system";
      request_id: string;
      origin:
        | "external_sheet_ingestion"
        | "reporting_projection"
        | "granot_lifecycle"
        | "ringcentral"
        | "vantage_admin";
    };

export type ChecksumArtifactKind = "ingestion_plan";

export type ChecksumEnvelope<T> = {
  checksum_version: 1;
  artifact_kind: ChecksumArtifactKind;
  schema_version: number;
  payload: T;
};

export type EffectiveCapability = {
  env_configured: boolean;
  env_enabled: boolean;
  owner_enabled: boolean;
  effective_enabled: boolean;
  reasons: readonly string[];
};
