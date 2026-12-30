import { Router, type Request, type Response } from "express";
import type { GranotWebhookEventType } from "../config/domain/granotWebhook";
import { logger } from "../logger";
import {
  getGranotWebhookAuth,
  requireGranotWebhookSecret,
} from "../middleware/requireGranotWebhookSecret";
import {
  captureGranotLifecycleWebhookReceipt,
  type CaptureGranotLifecycleWebhookInput,
  type CaptureGranotLifecycleWebhookResult,
} from "../services/granotLifecycle/capture";
import { incrementGranotLifecycleCaptureFailures } from "../services/granotLifecycle/metrics";
import { emitGranotLifecycleEvent } from "../services/granotLifecycle/observability";
import { publishGranotLifecycleReceiptWakeup } from "../services/granotLifecycle/queuePublisher";
import { granotLifecycleSafeErrorCode, safeLifecycleFailureLog } from "../services/granotLifecycle/safeLogging";
import { storeGranotBookingWebhook } from "../services/granotLifecycle/storeBookingWebhook";

type CaptureGranotLifecycleWebhook = (
  input: CaptureGranotLifecycleWebhookInput,
) => Promise<CaptureGranotLifecycleWebhookResult>;

type PublishGranotLifecycleWakeup = (message: {
  receipt_id: string;
}) => Promise<{ published: boolean }>;

export type GranotWebhookRouterDeps = {
  capture?: CaptureGranotLifecycleWebhook;
  storeBooking?: CaptureGranotLifecycleWebhook;
  publish?: PublishGranotLifecycleWakeup;
};

const routes: ReadonlyArray<{
  path: string;
  event_type: GranotWebhookEventType;
}> = [
  { path: "/api/webhooks/granot/lead-created", event_type: "lead_created" },
  {
    path: "/api/webhooks/granot/priority-updated",
    event_type: "priority_updated",
  },
  {
    path: "/api/webhooks/granot/booking-status-changed",
    event_type: "booking_status_changed",
  },
];

export function createGranotWebhookRouter(deps: GranotWebhookRouterDeps = {}) {
  const capture = deps.capture ?? captureGranotLifecycleWebhookReceipt;
  const storeBooking = deps.storeBooking ?? ((input) => storeGranotBookingWebhook(input));
  const publish = deps.publish ?? publishGranotLifecycleReceiptWakeup;
  const router = Router();

  for (const route of routes) {
    // Booking events are stored as evidence only. They never reach MongoDB, the queue or the To finish list.
    const evidenceOnly = route.event_type === "booking_status_changed";
    router.post(
      route.path,
      requireGranotWebhookSecret,
      async (req: Request, res: Response) => {
        const auth = getGranotWebhookAuth(req);
        if (!auth) {
          return res.status(401).json({
            ok: false,
            code: "GRANOT_WEBHOOK_UNAUTHORIZED",
            error: "Unauthorized",
          });
        }

        let result: CaptureGranotLifecycleWebhookResult;
        try {
          // Payload keys are evidence, not a schema. Granot may add unused
          // fields or drop unused ones (for example service_type / cubic_rate).
          result = await (evidenceOnly ? storeBooking : capture)({
            route_event_class: route.event_type,
            captured_at: new Date(),
            headers: req.headers,
            payload: req.body,
            authentication_method: auth.authentication_method,
          });
        } catch (error) {
          incrementGranotLifecycleCaptureFailures();
          // One log line (the closed event key) that also feeds the Health capture_unavailable counter.
          await emitGranotLifecycleEvent({
            level: "error",
            eventKey: "granot_lifecycle.capture.failed",
            category: evidenceOnly ? "booking" : "mongo",
            workflow: "granot_lifecycle_capture",
            summary: "Granot webhook receipt could not be stored.",
            details: {
              channel: "granot_webhook",
              event_class: route.event_type,
              code: granotLifecycleSafeErrorCode(error),
            },
            statusCode: 503,
          });
          return res.status(503).json({
            ok: false,
            error: "Webhook receipt could not be stored",
          });
        }

        if (!evidenceOnly) {
          try {
            await publish({ receipt_id: result.receipt_id });
          } catch (error) {
            logger.error(safeLifecycleFailureLog({
              error,
              msg: "granot_lifecycle.queue.publish_failed",
              receipt_id: result.receipt_id,
              observation_channel: "granot_webhook",
              route_event_class: route.event_type,
            }));
          }
        }

        return res.status(202).json({
          ok: true,
          accepted: true,
          event_type: route.event_type,
          receipt_id: result.receipt_id,
        });
      },
    );
  }

  return router;
}

export default createGranotWebhookRouter();
