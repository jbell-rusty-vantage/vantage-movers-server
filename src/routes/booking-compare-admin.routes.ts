/**
 * Booking Compare (B7b) and Conflicts (B8a) for the Owner: the last run's summary, a rate-limited Refresh, the
 * conflict list, "Keep as is" the day's sales to finalize, the four-way record comparison and the sheet check after a save. Mounted behind `requireApiSecret` in `v1.routes.ts`; Owner-only, like Systems.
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
import { verifyFields } from "../services/googleSheets/verifyFields";
import { compareBookingRecords } from "../services/bookingCompare/recordComparison";
import { COMPARE_WINDOW, readBookingCompareOverview, runBookingCompare } from "../services/bookingCompare/run";
import { MAX_SALE_DAYS, readSalesToFinalize } from "../services/bookingCompare/salesToFinalize";
import { isRegistryError, readAdminActorHeaders, requireRegistryOwnerActor } from "../services/operationsRegistry";
import type { RegistryActorContext } from "../services/operationsRegistry/types";

export type BookingCompareAdminRouteDeps = {
  connect?: () => Promise<unknown>;
  overview?: () => ReturnType<typeof readBookingCompareOverview>;
  run?: () => ReturnType<typeof runBookingCompare>;
  listConflicts?: (...args: Tail<typeof listBookingConflicts>) => ReturnType<typeof listBookingConflicts>;
  salesToFinalize?: (...args: Tail<typeof readSalesToFinalize>) => ReturnType<typeof readSalesToFinalize>;
  verifySheets?: (...args: Parameters<typeof verifyFields>) => ReturnType<typeof verifyFields>;
  compareRecords?: (...args: Tail<typeof compareBookingRecords>) => ReturnType<typeof compareBookingRecords>;
  decideConflict?: (...args: Tail<typeof decideBookingConflict>) => ReturnType<typeof decideBookingConflict>;
  requireOwner?: (req: Request) => Pick<RegistryActorContext, "actorId" | "actorLabel">;
};
type Tail<F extends (...args: never[]) => unknown> = Parameters<F> extends [unknown, ...infer Rest] ? Rest : never;

const listQuery = z.object({ state: z.enum(CONFLICT_STATES).default("open") }).strict();
const salesQuery = z.object({ from: z.iso.date(), to: z.iso.date() }).strict()
  .refine(({ from, to }) => from <= to, "from must not be after to.")
  .refine(({ from }) => from >= COMPARE_WINDOW.from, `Sales are checked from ${COMPARE_WINDOW.from}.`)
  .refine(({ from, to }) => (Date.parse(to) - Date.parse(from)) / 864e5 < MAX_SALE_DAYS, `Ask for at most ${MAX_SALE_DAYS} days at a time.`);
const jobQuery = z.object({ job_no: z.string().trim().regex(/^[A-Za-z]{0,3}\s?\d{5,12}$/, "Enter one job number, for example P5550001.") }).strict();
const recordQuery = z.object({ entity_model: z.enum(["FormLead", "CallLead", "BookedLead", "CancelledLead"]), id: z.string().regex(/^[a-f\d]{24}$/i, "Enter a record id.") }).strict();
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
  const salesToFinalize = deps.salesToFinalize ?? ((range) => readSalesToFinalize(mongoose.connection.db!, range));
  const compareRecords = deps.compareRecords ?? ((scope) => compareBookingRecords(mongoose.connection.db!, scope));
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

  /**
   * Read-only, and the only routes here the MCP server reads with the API key: it signs the Owner in itself. A dashboard
   * user still has to be the Owner, and scoped keys and extension sessions are refused like everywhere above.
   */
  const ownerRead = (path: string, read: (query: Request["query"]) => Promise<{ status: "ok"; data: unknown } | { status: "disabled" | "not_connected" }>) =>
    router.get(path, async (req, res) => {
      try {
        const auth = (req as Request & { vantageAuth?: VantageAuthContext }).vantageAuth;
        if (auth?.kind !== "secret" || readAdminActorHeaders(req).adminRole) requireOwner(req);
        const outcome = await read(req.query);
        if (outcome.status !== "ok") return res.status(409).json({ ok: false, code: outcome.status, error: REFUSALS[outcome.status] });
        return res.set("Cache-Control", "no-store").json({ ok: true, data: outcome.data });
      } catch (error) {
        return sendError(req, res, error);
      }
    });
  ownerRead("/api/v1/admin/booking-sales-to-finalize", async (query) => {
    const range = salesQuery.parse(query);
    await connect();
    return salesToFinalize(range);
  });
  ownerRead("/api/v1/admin/booking-record-comparison", async (query) => {
    const scope = "job_no" in query ? jobQuery.parse(query) : salesQuery.parse(query);
    await connect();
    return compareRecords(scope);
  });
  // After a save: is this record, and everything linked to it, on the right Master sheet rows?
  ownerRead("/api/v1/admin/record-sheet-check", async (query) => {
    const { entity_model, id } = recordQuery.parse(query);
    await connect();
    const { checked_at, items } = await (deps.verifySheets ?? verifyFields)({ entity_model, ids: [id.toLowerCase()] });
    return { status: "ok", data: { checked_at, ...items[0] } };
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
