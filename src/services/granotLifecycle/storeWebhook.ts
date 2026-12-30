import type { GranotWebhookEventType } from "../../config/domain/granotWebhook";
import { getMongoDatabaseName } from "../../config/domain/runtime";
import {
  CLOUD_STORAGE_NAMESPACES,
  CONTENT_TYPES,
  granotWebhookObjectName,
  sha256Hex,
  storeForNamespace,
  type ObjectStore,
} from "../cloudStorage";
import {
  buildGranotObservationReceiptInsert,
  type CaptureGranotLifecycleWebhookInput,
  type CaptureGranotLifecycleWebhookResult,
} from "./capture";

/**
 * Granot webhooks that are only kept, never acted on (jbell): `booking_status_changed` since December 29, 2026 and
 * `lead_created` since December 30, 2026. `priority_updated` is the only webhook that updates leads.
 */
const STORED_ONLY = {
  booking_status_changed: "granot-booking-webhooks",
  lead_created: "granot-lead-created-webhooks",
} as const;

export type StoredOnlyWebhook = keyof typeof STORED_ONLY;

export function isStoredOnlyWebhook(eventType: GranotWebhookEventType): eventType is StoredOnlyWebhook {
  return eventType in STORED_ONLY;
}

const stores = new Map<StoredOnlyWebhook, ObjectStore>();
/** Code defaults, never the Mongo override: storing a delivery must not depend on MongoDB. */
function webhookStore(eventType: StoredOnlyWebhook): ObjectStore {
  let store = stores.get(eventType);
  if (!store) {
    const namespace = STORED_ONLY[eventType];
    store = storeForNamespace({ ...CLOUD_STORAGE_NAMESPACES[namespace], namespace, source: "default" });
    stores.set(eventType, store);
  }
  return store;
}

/**
 * Saves one JSON object per delivery in Cloud Storage: nothing in MongoDB, no wake-up, no lead change, no case. The
 * credential is already redacted and the headers allowlisted, exactly as for a Mongo receipt.
 */
export async function storeGranotWebhook(
  input: CaptureGranotLifecycleWebhookInput & { route_event_class: StoredOnlyWebhook },
  store: ObjectStore = webhookStore(input.route_event_class),
): Promise<CaptureGranotLifecycleWebhookResult> {
  const { processing: _processing, ...evidence } = buildGranotObservationReceiptInsert(input);
  const bytes = Buffer.from(JSON.stringify(evidence));
  const { name } = await store.put({
    name: granotWebhookObjectName(store.prefix, getMongoDatabaseName(), input.captured_at, sha256Hex(bytes)),
    bytes,
    contentType: CONTENT_TYPES.json,
  });
  return { receipt_id: name.slice(name.lastIndexOf("/") + 1, -".json".length) };
}
