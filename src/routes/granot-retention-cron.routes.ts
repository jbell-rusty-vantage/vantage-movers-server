import { retireLeadEvidence } from "../services/granotHistory/retireLeadEvidence";
import { retireCompletedWebhooks } from "../services/granotHistory/completedWebhooks";
import mongoose from "mongoose";
import { Router } from "express";
import { connectMongo } from "../db";
import { logger } from "../logger";
import { retireUsedReceipts } from "../services/granotHistory/retireOnUse";
import { endOfLifePass } from "../services/granotHistory/endOfLife";
import { archiveDueScheduledRuns } from "../services/granotHistory/scheduledRunArchive";
import { requireCronAuth } from "./sales-intelligence-cron.routes";
const router = Router();
router.all(
  "/api/cron/granot-storage-retention",
  requireCronAuth,
  async (_req, res, next) => {
    try {
      await connectMongo();
      const db = mongoose.connection.db;
      if (!db) throw new Error("Granot retention database unavailable");
      const passMs: Record<string, number> = {};
      const timed = <T>(name: string, pass: Promise<T>) => {
        const started = Date.now();
        return pass.finally(() => { passMs[name] = Date.now() - started; });
      };
      const [receipts, runs, webhooks, evidence, endOfLife] = await Promise.allSettled([
        timed("receipts", retireUsedReceipts(db)),
        timed("runs", archiveDueScheduledRuns(db)),
        timed("webhooks", retireCompletedWebhooks(db)),
        timed("evidence", retireLeadEvidence(db)),
        timed("end_of_life", endOfLifePass(db)),
      ]);
      logger.info({ msg: "granot_retention.passes_timed", pass_ms: passMs });
      if (receipts.status === "rejected") throw receipts.reason;
      if (runs.status === "rejected") throw runs.reason;
      if (webhooks.status === "rejected") throw webhooks.reason;
      if (evidence.status === "rejected") throw evidence.reason;
      if (endOfLife.status === "rejected") throw endOfLife.reason;
      const eolFailed = endOfLife.value.status === "failed" || endOfLife.value.failures > 0;
      res.status(runs.value.failures || webhooks.value.failures || ("failures" in receipts.value && receipts.value.failures) || eolFailed ? 503 : 200).json({ ...receipts.value, scheduled_runs: runs.value, completed_webhooks: webhooks.value, lead_evidence:evidence.value, end_of_life: endOfLife.value });
    } catch (e) {
      next(e);
    }
  },
);
export default router;
