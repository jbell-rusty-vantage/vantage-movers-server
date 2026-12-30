/** What every `/api/v1` route file shares: error answers, the `:id` check and who is calling. */
import { type NextFunction, type Request, type Response } from "express";
import mongoose from "mongoose";
import type { Logger } from "pino";
import { ZodError } from "zod";
import { isBookingJobNumberError } from "../services/bookings/bookingJobNumberGuard";
import { isCancellationAlreadyRecordedError } from "../services/cancellations/cancellationResolver";
import { isBookingJobNumberDuplicateKey, isNewBookingRefusedError } from "../services/bookings/newBookingGuard";
import { logger as rootLogger } from "../logger";
import type { VantageAuthContext } from "../middleware/requireApiSecret";
import { V1ServiceError } from "../services/v1.service";
import { deriveTrustedOwnerActor } from "../services/employeeBookings/reconciliationPolicy";
import { AppError } from "../services/errors";
import { isRegistryError } from "../services/operationsRegistry";
import { adminScopeOnlyQuerySchema } from "../validation/v1.validation";

type RequestWithLogger = Request & {
  log?: Logger;
  id?: string | number | object;
  originalUrl?: string;
  url?: string;
  path?: string;
};

/** Validates only `database_scope`, before any Mongo connection: omitted or "production" passes. */
export function rejectRetiredDatabaseScope(req: Request, res: Response, next: NextFunction) {
  try {
    adminScopeOnlyQuerySchema.parse({ database_scope: req.query.database_scope });
    return next();
  } catch (error) {
    return sendError(req, res, error);
  }
}

export function requestLogger(req: Request): Logger {
  return (req as RequestWithLogger).log ?? rootLogger;
}

export function requestId(req: Request): string | number | object {
  return (req as RequestWithLogger).id ?? "unknown";
}

export function requestPath(req: Request): string {
  const r = req as RequestWithLogger;
  return r.path ?? (r.originalUrl ?? r.url ?? "").split("?")[0];
}

export function requestOriginalUrl(req: Request): string {
  const r = req as RequestWithLogger;
  return (r.originalUrl ?? r.url ?? "").split("?")[0];
}

export function getValidObjectId(req: Request): string {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    throw new V1ServiceError("Invalid Mongo ObjectId", 400);
  }

  return id;
}

export function getVantageAuth(req: Request): VantageAuthContext | undefined {
  return (req as Request & { vantageAuth?: VantageAuthContext }).vantageAuth;
}

export function requireOwnerActor(req: Request): {
  actor: string;
  ownerId?: string;
  ownerEmail?: string;
} {
  const auth = (req as Request & { vantageAuth?: VantageAuthContext })
    .vantageAuth;
  return deriveTrustedOwnerActor(auth, {
    adminUserId: req.header("x-vantage-admin-user-id"),
    adminEmail: req.header("x-vantage-admin-email"),
    adminRole: req.header("x-vantage-admin-role"),
  });
}

export async function sendError(req: Request, res: Response, error: unknown) {
  const log = requestLogger(req);
  const rid = requestId(req);

  if (error instanceof ZodError) {
    return res.status(400).json({
      ok: false,
      error: "Invalid request payload",
      issues: error.issues,
    });
  }

  // A second booking with a job number another booking holds (unique `normalized_job_no` index),
  // for example a leadless or referral retry after a lost response. A conflict, not a server fault.
  if (isBookingJobNumberDuplicateKey(error)) {
    log.warn(
      { requestId: rid, ...routeFailureLogFields(req, 409), event_key: "booking.job_number_taken", reason: "job_number_taken" },
      "Booking job number already held",
    );
    return res.status(409).json({
      ok: false,
      code: "app.conflict",
      reason: "job_number_taken",
      error: "Another booking already uses this job number",
    });
  }

  if (error instanceof mongoose.Error.VersionError) {
    return res.status(409).json({
      ok: false,
      error: "The record changed while this request was being processed",
    });
  }

  // `V1ServiceError` extends `AppError` (refactor plan 10), so this single
  // branch covers both legacy throws and the new typed subclasses
  // (`NotFoundError`, `ConflictError`, etc.). Response shape and status
  // are preserved for V1ServiceError -- public `message` and `statusCode`
  // map exactly as before.
  if (error instanceof AppError) {
    // 5xx AppErrors are dependency/infra failures (e.g. the 503 thrown by
    // `connectMongo` when Atlas is unreachable). Log them at error level
    // with the underlying cause so the raw driver/OpenSSL text is captured
    // here instead of being swallowed into the response body. Client-facing
    // 4xx AppErrors stay quiet -- they are expected outcomes.
    if (error.statusCode >= 500) {
      log.error(
        {
          err: error,
          requestId: rid,
          ...routeFailureLogFields(req, error.statusCode),
          ...error.toLog(),
        },
        "Request failed with server-side AppError",
      );
    }
    if (isRegistryError(error)) {
      return res.status(error.statusCode).json(error.toHttpBody());
    }
    if (isBookingJobNumberError(error)) {
      return res.status(error.statusCode).json(error.toHttpBody());
    }
    if (isCancellationAlreadyRecordedError(error)) {
      return res.status(error.statusCode).json(error.toHttpBody());
    }
    if (isNewBookingRefusedError(error)) {
      return res.status(error.statusCode).json(error.toHttpBody());
    }
    return res.status(error.statusCode).json({
      ok: false,
      error: error.message,
    });
  }

  // Truly unexpected error: log the full object (pino's `err` serializer
  // preserves name/message/stack) so operators can see the real cause
  // rather than pino-http's synthetic "failed with status code 500".
  log.error(
    { err: error, requestId: rid, ...routeFailureLogFields(req, 500) },
    "Unhandled error while processing request",
  );
  const message = error instanceof Error ? error.message : "Unknown API error";
  return res.status(500).json({
    ok: false,
    error: message,
  });
}

/**
 * Classifies an unexpected 5xx by route so log search finds
 * `lead.route.failed`, `booking.route.failed`, etc.
 */
function routeFailureLogFields(
  req: Request,
  statusCode: number,
): { event_key: string; workflow: string; method: string; route: string; status_code: number } {
  const path = requestPath(req);
  const { eventKey, workflow } = classifyRouteFailure(path);
  return { event_key: eventKey, workflow, method: req.method, route: path, status_code: statusCode };
}

function classifyRouteFailure(path: string): {
  eventKey: string;
  workflow: string;
} {
  if (path.includes("/booked-leads")) {
    return { eventKey: "booking.route.failed", workflow: "booking_route" };
  }
  if (path.includes("/cancelled-leads")) {
    return { eventKey: "cancellation.route.failed", workflow: "cancellation_route" };
  }
  if (path.includes("/form-leads") || path.includes("/call-leads")) {
    return { eventKey: "lead.route.failed", workflow: "lead_route" };
  }
  return { eventKey: "http.request.5xx", workflow: "http_request" };
}
