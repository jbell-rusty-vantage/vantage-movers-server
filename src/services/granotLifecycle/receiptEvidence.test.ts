import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { canonicalJson } from "../durableWork/checksum";
import {
  hashCredentialRedactedPayload,
} from "./receiptEvidence";

test("[AC-02][AC-35] hashes canonical credential-redacted JSON as lowercase SHA-256 hex", () => {
  const payload = {
    event_type: "lead_created",
    "X-API-SECRET": "must-not-be-hashed",
    nested: { authorization: "must-not-be-hashed", priority: "1" },
  };

  const evidence = hashCredentialRedactedPayload(payload);
  const expected = createHash("sha256")
    .update(
      canonicalJson({
        event_type: "lead_created",
        nested: { priority: "1" },
      }),
      "utf8",
    )
    .digest("hex");

  assert.equal(evidence.payload_sha256, expected);
  assert.match(evidence.payload_sha256, /^[0-9a-f]{64}$/);
  assert.equal(evidence.payload_sha256, evidence.payload_sha256.toLowerCase());
  assert.deepEqual(evidence.redacted_payload, {
    event_type: "lead_created",
    nested: { priority: "1" },
  });
});
