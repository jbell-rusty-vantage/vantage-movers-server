/**
 * Booking Compare for the Owner (B7b): the last run's summary and a rate-limited Refresh. Mounted behind
 * `requireApiSecret` in `v1.routes.ts`; Owner-only, like Systems. The rows themselves arrive with Conflicts (B8).
 */
import { Router, type Request, type Response } from "express";
import mongoose from "mongoose";
import { connectMongo } from "../db";
import { logger } from "../logger";
import type { VantageAuthContext } from "../middleware/requireApiSecret";
import { OwnerWorkbookError } from "../services/bookingCompare/ownerWorkbook";
import { readBookingCompareOverview, runBookingCompare } from "../services/bookingCompare/run";
import { isRegistryError, requireRegistryOwnerActor } from "../services/operationsRegistry";

export type BookingCompareAdminRouteDeps = {
  connect?: () => Promise<unknown>;
  overview?: () => ReturnType<typeof readBookingCompareOverview>;
  run?: () => ReturnType<typeof runBookingCompare>;
  requireOwner?: (req: Request) => unknown;
};

const REFUSALS = {
  disabled: "Compare is switched off.",
  lease_held: "A Compare run is already in progress.",
  too_soon: "Compare ran less than 2 minutes ago. Try again shortly.",
  not_connected: "The Owner sheet is not connected.",
} as const;

function sendError(req: Request, res: Response, error: unknown) {
  if (isRegistryError(error)) {
    return res.status(403).json({ ok: false, error: "Compare is for the Owner only.", registry_code: error.registryCode });
  }
  ((req as Request & { log?: typeof logger }).log ?? logger).error({ msg: "booking_compare.request_failed", err: error });
  if (error instanceof OwnerWorkbookError) return res.status(502).json({ ok: false, code: error.code, error: error.message });
  return res.status(500).json({ ok: false, error: "Compare failed. Try again in a minute." });
}

export function createBookingCompareAdminRouter(deps: BookingCompareAdminRouteDeps = {}): Router {
  const router = Router();
  const connect = deps.connect ?? connectMongo;
  const overview = deps.overview ?? (() => readBookingCompareOverview(mongoose.connection.db!));
  const run = deps.run ?? (() => runBookingCompare(mongoose.connection.db!, "refresh"));
  const requireOwner = deps.requireOwner ??
    ((req: Request) => requireRegistryOwnerActor(req, (req as Request & { vantageAuth?: VantageAuthContext }).vantageAuth));

  router.get("/api/v1/admin/booking-compare", async (req, res) => {
    try {
      requireOwner(req);
      await connect();
      return res.set("Cache-Control", "no-store").json({ ok: true, data: await overview() });
    } catch (error) {
      return sendError(req, res, error);
    }
  });

  router.post("/api/v1/admin/booking-compare/runs", async (req, res) => {
    try {
      requireOwner(req);
      await connect();
      const outcome = await run();
      if (outcome.status !== "succeeded") {
        return res.status(outcome.status === "too_soon" ? 429 : 409).json({ ok: false, code: outcome.status, error: REFUSALS[outcome.status] });
      }
      return res.json({ ok: true, data: { run_id: outcome.run_id, result: outcome.result } });
    } catch (error) {
      return sendError(req, res, error);
    }
  });

  return router;
}

export default createBookingCompareAdminRouter();
