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
