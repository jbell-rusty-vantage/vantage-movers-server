import { Router, type Request, type Response } from "express";
import mongoose from "mongoose";
import type { Logger } from "pino";
import { connectMongo } from "../db";
import { logger as rootLogger } from "../logger";
import { runBookingCompare } from "../services/bookingCompare/run";
import { requireCronAuth } from "./sales-intelligence-cron.routes";

/**
 * Daily Booking Compare (B7b). Vercel Cron invokes `ALL /api/cron/booking-compare` at `15 11 * * *` UTC
 * (06:15 New York in winter). A switched-off, unconnected or already running Compare answers 200 with
 * `skipped: true`; a failed run answers 500 so the error alert fires.
 */
export type BookingCompareCronRouteDeps = { connect?: () => Promise<unknown>; run?: () => ReturnType<typeof runBookingCompare> };

export function createBookingCompareCronRouter(deps: BookingCompareCronRouteDeps = {}): Router {
  const router = Router();
  const connect = deps.connect ?? connectMongo;
  const run = deps.run ?? (() => runBookingCompare(mongoose.connection.db!, "cron"));

  router.all("/api/cron/booking-compare", requireCronAuth, async (req: Request, res: Response) => {
    const log = (req as Request & { log?: Logger }).log ?? rootLogger;
    try {
      await connect();
      const outcome = await run();
      if (outcome.status !== "succeeded") {
        log.info({ msg: "booking_compare.run.skipped", reason: outcome.status });
        return res.json({ ok: true, skipped: true, reason: outcome.status });
      }
      const { counts, inputs } = outcome.result;
      log.info({ msg: "booking_compare.run", run_id: outcome.run_id, inputs, counts });
      return res.json({ ok: true, run_id: outcome.run_id, counts });
    } catch (error) {
      log.error({ err: error, msg: "booking_compare.run.failed" });
      return res.status(500).json({ ok: false, error: "Booking Compare failed" });
    }
  });

  return router;
}

export default createBookingCompareCronRouter();
