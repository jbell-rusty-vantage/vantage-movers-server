import type { NextFunction, Request, Response } from "express";
import { isRegistryError, requireRegistryOwnerActor } from "../services/operationsRegistry";
import { OWNER_ONLY_BOOKING_UPDATE_FIELDS } from "../validation/v1.validation";
import type { VantageAuthContext } from "./requireApiSecret";

/**
 * `PATCH /api/v1/booked-leads/:id` is open to signed Admins, except for the fields that overrule a normal
 * booking rule (a former agent, the source Compare reads): those need a signed Owner.
 */
export function requireOwnerBookingFields(req: Request, res: Response, next: NextFunction) {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!OWNER_ONLY_BOOKING_UPDATE_FIELDS.some((field) => body[field] !== undefined)) return next();
  try {
    requireRegistryOwnerActor(req, (req as Request & { vantageAuth?: VantageAuthContext }).vantageAuth);
  } catch (error) {
    if (isRegistryError(error)) return res.status(error.statusCode).json(error.toHttpBody());
    return next(error);
  }
  return next();
}
