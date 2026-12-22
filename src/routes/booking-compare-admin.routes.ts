/**
 * Booking Compare (B7b) and Conflicts (B8a) for the Owner: the last run's summary, a rate-limited Refresh, the
 * conflict list and "Keep as is". Mounted behind `requireApiSecret` in `v1.routes.ts`; Owner-only, like Systems.
 * Fixing a conflict uses the existing booking and cancellation routes; nothing here changes a booking.
 */
import { Router, type Request, type Response } from "express";
import mongoose from "mongoose";
import { z, ZodError } from "zod";
import { connectMongo } from "../db";
import { logger } from "../logger";
import type { VantageAuthContext } from "../middleware/requireApiSecret";
import { CONFLICT_STATES } from "../services/bookingCompare/conflicts";
import { decideBookingConflict, listBookingConflicts } from "../services/bookingCompare/conflictStore";
import { OwnerWorkbookError } from "../services/bookingCompare/ownerWorkbook";
import { readBookingCompareOverview, runBookingCompare } from "../services/bookingCompare/run";
import { isRegistryError, requireRegistryOwnerActor } from "../services/operationsRegistry";
import type { RegistryActorContext } from "../services/operationsRegistry/types";

export type BookingCompareAdminRouteDeps = {
  connect?: () => Promise<unknown>;
  overview?: () => ReturnType<typeof readBookingCompareOverview>;
  run?: () => ReturnType<typeof runBookingCompare>;
  listConflicts?: (...args: Tail<typeof listBookingConflicts>) => ReturnType<typeof listBookingConflicts>;
  decideConflict?: (...args: Tail<typeof decideBookingConflict>) => ReturnType<typeof decideBookingConflict>;
  requireOwner?: (req: Request) => Pick<RegistryActorContext, "actorId" | "actorLabel">;
};
type Tail<F extends (...args: never[]) => unknown> = Parameters<F> extends [unknown, ...infer Rest] ? Rest : never;

const listQuery = z.object({ state: z.enum(CONFLICT_STATES).default("open") }).strict();
const decisionBody = z.object({
  action: z.enum(["keep_as_is", "undo_keep_as_is"]),
  /** The fingerprint the Owner was looking at: a conflict whose facts changed since is refused. */
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  note: z.string().trim().max(500, "Notes can be at most 500 characters.").nullish(),
}).strict();

const REFUSALS = {
  disabled: "Compare is switched off.",
  lease_held: "A Compare run is already in progress.",
  too_soon: "Compare ran less than 2 minutes ago. Try again shortly.",
  not_connected: "The Owner sheet is not connected.",
} as const;

function sendError(req: Request, res: Response, error: unknown) {
  if (error instanceof ZodError) return res.status(400).json({ ok: false, error: error.issues[0]?.message ?? "Invalid request.", issues: error.issues });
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
  const listConflicts = deps.listConflicts ?? ((state) => listBookingConflicts(mongoose.connection.db!, state));
  const decideConflict = deps.decideConflict ?? ((id, decision, by, now) => decideBookingConflict(mongoose.connection.db!, id, decision, by, now));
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

  router.get("/api/v1/admin/booking-conflicts", async (req, res) => {
    try {
      requireOwner(req);
      const { state } = listQuery.parse(req.query);
      await connect();
      return res.set("Cache-Control", "no-store").json({ ok: true, data: await listConflicts(state) });
    } catch (error) {
      return sendError(req, res, error);
    }
  });

  router.post("/api/v1/admin/booking-conflicts/:id/decision", async (req, res) => {
    try {
      const actor = requireOwner(req);
      const decision = decisionBody.parse(req.body);
      await connect();
      const outcome = await decideConflict(req.params.id, decision, { id: actor.actorId, label: actor.actorLabel });
      if (outcome.status === "not_found") return res.status(404).json({ ok: false, code: "not_found", error: "This conflict no longer exists." });
      if (outcome.status === "stale") {
        return res.status(409).json({ ok: false, code: "stale", error: "This conflict changed since you opened it. Review it again.", data: outcome.conflict });
      }
      return res.json({ ok: true, data: outcome.conflict });
    } catch (error) {
      return sendError(req, res, error);
    }
  });

  return router;
}

export default createBookingCompareAdminRouter();
