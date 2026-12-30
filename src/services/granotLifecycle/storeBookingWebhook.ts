import { getMongoDatabaseName } from "../../config/domain/runtime";
import {
  CLOUD_STORAGE_NAMESPACES,
  CONTENT_TYPES,
  granotBookingWebhookObjectName,
  sha256Hex,
  storeForNamespace,
  type ObjectStore,
} from "../cloudStorage";
import {
  buildGranotObservationReceiptInsert,
  type CaptureGranotLifecycleWebhookInput,
  type CaptureGranotLifecycleWebhookResult,
} from "./capture";

let production: ObjectStore | undefined;
/** Code defaults, never the Mongo override: storing a delivery must not depend on MongoDB. */
const bookingWebhookStore = () =>
  (production ??= storeForNamespace({
    ...CLOUD_STORAGE_NAMESPACES["granot-booking-webhooks"],
    namespace: "granot-booking-webhooks",
    source: "default",
  }));

/**
 * Granot's booking-status-changed deliveries are kept as evidence only (jbell, December 29, 2026): one JSON object
 * per delivery in Cloud Storage, nothing in MongoDB, no wake-up, no To finish case. The credential is already
 * redacted and the headers allowlisted, exactly as for a Mongo receipt.
 */
export async function storeGranotBookingWebhook(
  input: CaptureGranotLifecycleWebhookInput,
  store: ObjectStore = bookingWebhookStore(),
): Promise<CaptureGranotLifecycleWebhookResult> {
  const { processing: _processing, ...evidence } = buildGranotObservationReceiptInsert(input);
  const bytes = Buffer.from(JSON.stringify(evidence));
  const { name } = await store.put({
    name: granotBookingWebhookObjectName(store.prefix, getMongoDatabaseName(), input.captured_at, sha256Hex(bytes)),
    bytes,
    contentType: CONTENT_TYPES.json,
  });
  return { receipt_id: name.slice(name.lastIndexOf("/") + 1, -".json".length) };
}
