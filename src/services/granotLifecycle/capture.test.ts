import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  buildGranotChannelReceiptInsert,
  captureChannelOperationReceipt,
  captureGranotLifecycleWebhookReceipt,
  type GranotChannelReceiptInsert,
  type GranotObservationReceiptInsert,
} from "./capture";
import type { DurableActor } from "../durableWork/types";
import { CLOUD_STORAGE_NAMESPACES, createFakeBucket, storeForNamespace } from "../cloudStorage";
import { storeGranotWebhook } from "./storeWebhook";
import {
  getGranotLifecycleReceiptsTotal,
  resetGranotLifecycleMetrics,
} from "./metrics";
import {
  clearCapturedDailyOperationsFacts,
  getCapturedDailyOperationsFacts,
} from "../dailyOperations/testDailyOperationsSink";

const capturedAt = new Date("2026-08-17T16:00:00.000Z");
const syntheticPayload = {
  event_type: "lead_created",
  job_no: "567632",
  priority: "1",
};

afterEach(() => {
  resetGranotLifecycleMetrics();
  clearCapturedDailyOperationsFacts();
});

test("[AC-01][AC-35] capture writes a complete v2 webhook receipt with proven auth and no later fields", async () => {
  const persisted: GranotObservationReceiptInsert[] = [];
  const result = await captureGranotLifecycleWebhookReceipt(
    {
      route_event_class: "priority_updated",
      captured_at: capturedAt,
      headers: {
        "Content-Type": "application/json",
        "x-api-secret": "must-not-be-stored",
        authorization: "Bearer must-not-be-stored",
        cookie: "must-not-be-stored",
        "x-forwarded-for": "203.0.113.10",
        "x-granot-delivery-id": "delivery-123",
        "x-request-id": "synthetic-request",
      },
      payload: {
        ...syntheticPayload,
        "x-api-secret": "must-not-be-stored",
      },
      authentication_method: "body_secret",
    },
    async (document) => {
      persisted.push(document);
      return { receipt_id: "receipt-1" };
    },
  );

  assert.deepEqual(result, { receipt_id: "receipt-1" });
  assert.equal(persisted.length, 1);
  const document = persisted[0];
  assert.ok(document);
  assert.equal(document.source_system, "granot");
  assert.equal(document.observation_channel, "granot_webhook");
  assert.equal(document.captured_at.toISOString(), capturedAt.toISOString());
  assert.equal(document.route_event_class, "priority_updated");
  assert.equal(document.authentication_method, "body_secret");
  assert.equal(document.evidence_version, 2);
  assert.equal(document.provider, "granot");
  assert.equal(document.payload_kind, "object");
  assert.deepEqual(document.payload, syntheticPayload);
  assert.deepEqual(document.headers, {
    "content-type": "application/json",
    "x-request-id": "synthetic-request",
  });
  assert.deepEqual(document.processing, {
    state: "pending",
    technical_attempts: 0,
    match_attempt: 0,
    next_attempt_at: capturedAt,
    manual_requeue_count: 0,
  });
  assert.equal("event_type" in document, false);
  assert.equal("received_at" in document, false);
  assert.equal("schema_version" in document, false);
  assert.equal("processing_status" in document, false);
  assert.equal("processing_attempts" in document, false);
  assert.equal("channel_operation_kind" in document, false);
  assert.equal("channel_operation_id" in document, false);
  assert.equal("initiator" in document, false);
  assert.equal(JSON.stringify(document).includes("must-not-be-stored"), false);
  assert.equal(
    getGranotLifecycleReceiptsTotal({
      channel: "granot_webhook",
      event_class: "priority_updated",
    }),
    1,
  );
});

test("[AC-02] identical webhook deliveries stay distinct receipts and may share the diagnostic hash", async () => {
  const persisted: GranotObservationReceiptInsert[] = [];
  const first = await captureGranotLifecycleWebhookReceipt(
    webhookInput(),
    async (document) => {
      persisted.push(document);
      return { receipt_id: "receipt-a" };
    },
  );
  const second = await captureGranotLifecycleWebhookReceipt(
    webhookInput(),
    async (document) => {
      persisted.push(document);
      return { receipt_id: "receipt-b" };
    },
  );

  assert.notEqual(first.receipt_id, second.receipt_id);
  assert.equal(persisted.length, 2);
  assert.equal(persisted[0]?.payload_sha256, persisted[1]?.payload_sha256);
  assert.deepEqual(persisted[0]?.payload, persisted[1]?.payload);
});

for (const [eventType, namespace] of [
  ["booking_status_changed", "granot-booking-webhooks"],
  ["lead_created", "granot-lead-created-webhooks"],
] as const) {
  test(`a ${eventType} webhook becomes one readable object by day, without its credential or a recovery clock`, async () => {
    const bucket = createFakeBucket();
    const store = storeForNamespace({ ...CLOUD_STORAGE_NAMESPACES[namespace], namespace, source: "default" }, bucket);
    const { receipt_id } = await storeGranotWebhook({
      ...webhookInput(),
      route_event_class: eventType,
      payload: { event_type: "booked", job_no: "567632", "x-api-secret": "synthetic-secret" },
    }, store);

    const { items } = await store.list({ prefix: store.prefix });
    assert.equal(items.length, 1);
    assert.match(items[0]!.name, new RegExp(`^history/${namespace}/v1/\\w+/2026-08-17/160000000-[a-f0-9]{64}\\.json$`));
    assert.ok(items[0]!.name.endsWith(`/${receipt_id}.json`));
    assert.equal(items[0]!.recoveryClockStartedAt, undefined);
    const text = bucket.peek(items[0]!.name)!.bytes.toString();
    assert.equal(text.includes("synthetic-secret"), false);
    const saved = JSON.parse(text);
    assert.deepEqual([saved.route_event_class, saved.captured_at, saved.payload.event_type, saved.payload.job_no],
      [eventType, capturedAt.toISOString(), "booked", "567632"]);
  });
}

test("[AC-01] capture refuses an unproven authentication method before persist", async () => {
  const persisted: GranotObservationReceiptInsert[] = [];
  await assert.rejects(
    captureGranotLifecycleWebhookReceipt(
      {
        ...webhookInput(),
        authentication_method: "legacy_unknown" as never,
      },
      async (document) => {
        persisted.push(document);
        return { receipt_id: "receipt-should-not-exist" };
      },
    ),
    /proven authentication method/,
  );
  assert.equal(persisted.length, 0);
  assert.equal(
    getGranotLifecycleReceiptsTotal({
      channel: "granot_webhook",
      event_class: "lead_created",
    }),
    0,
  );
});

function webhookInput(
  overrides: Partial<{
    route_event_class: "lead_created" | "priority_updated" | "booking_status_changed";
    payload: unknown;
  }> = {},
) {
  return {
    route_event_class: "lead_created" as const,
    captured_at: capturedAt,
    headers: { "content-type": "application/json" },
    payload: syntheticPayload,
    authentication_method: "header_secret" as const,
    ...overrides,
  };
}

const ownerInitiator: DurableActor = {
  actor_type: "owner",
  actor_id: "owner-1",
  actor_label: "owner@example.invalid",
  actor_role: "owner",
  request_id: "req-extension-1",
  origin: "browser_extension",
};

const applyItem = {
  operation_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  operation_kind: "lead_snapshot_apply" as const,
  granot_statement: { source: "Synthetic Forms", priority: "1", user: "MIKE", rep: "SALES" },
};

function channelInput(overrides: Record<string, unknown> = {}) {
  return {
    observation_channel: "browser_extension" as const,
    authentication_method: "extension_session" as const,
    channel_operation_kind: "lead_snapshot_apply" as const,
    channel_operation_id: applyItem.operation_id,
    captured_at: capturedAt,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer must-not-be-stored",
      cookie: "must-not-be-stored",
    },
    payload: applyItem,
    initiator: ownerInitiator,
    ...overrides,
  };
}

test("[AC-02][AC-33][AC-35] extension channel capture stores one browser_extension receipt and redacts credentials", async () => {
  const persisted: GranotChannelReceiptInsert[] = [];
  const result = await captureChannelOperationReceipt(
    channelInput(),
    async (document) => {
      persisted.push(document);
      return { receipt_id: "ext-receipt-1" };
    },
  );
  assert.equal(result.status, "inserted");
  assert.equal(result.receipt_id, "ext-receipt-1");
  assert.equal(persisted.length, 1);
  const document = persisted[0];
  assert.ok(document);
  assert.equal(document.observation_channel, "browser_extension");
  assert.equal(document.authentication_method, "extension_session");
  assert.equal(document.channel_operation_kind, "lead_snapshot_apply");
  assert.equal(document.channel_operation_id, applyItem.operation_id);
  assert.equal(document.initiator?.origin, "browser_extension");
  assert.equal(document.evidence_version, 2);
  assert.deepEqual(document.headers, { "content-type": "application/json" });
  assert.equal(JSON.stringify(document).includes("must-not-be-stored"), false);
  assert.equal("route_event_class" in document, false);
});




test("channel capture replay does not increment Daily Operations", async () => {
  const firstHash = buildGranotChannelReceiptInsert(channelInput()).payload_sha256;
  const result = await captureChannelOperationReceipt(
    channelInput(),
    async () => {
      throw Object.assign(new Error("duplicate"), { code: 11000 });
    },
    async () => ({
      _id: { toString: () => "winner-receipt" } as never,
      payload_sha256: firstHash,
      channel_operation_kind: "lead_snapshot_apply",
    }),
  );
  assert.equal(result.status, "replayed");
  assert.deepEqual(getCapturedDailyOperationsFacts(), []);
});
