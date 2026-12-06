import { logger } from "../logger";
import { timingSafeEqual } from "node:crypto";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { estimatesCronDecision } from "../services/granotHttpCollector/estimatesCron";
import { poolCronDuties, poolDiscoveryDateChunks } from '../services/granotHttpCollector/poolCron';
import { salesOutreachConfigurationLoader } from '../services/salesOutreach/config/load';
import { poolEnabled } from '../services/salesOutreach/pool/policy';
import {
  checkDueEstimatesCoverage,
  createEstimatesSchedule,
  dispatchEstimatesSchedule,
  recoverGranotRuns,
  runGranotWorker,
  estimatesScheduledWindows,
} from "../services/granotHttpCollector/runWorkflow";
import { GRANOT_ESTIMATES_CRON_ACTOR_ID } from "../services/domainCommands/types";
import type { DurableActor } from "../services/durableWork/types";

const router = Router();

router.get("/api/cron/granot-collection-deadline", requireCronAuth, async (_req, res) => {
  try {
    const late = await checkDueEstimatesCoverage(new Date());
    if (late.length) logger.error({ msg: "granot_automation.collection_overdue", late });
    return res.status(late.length ? 503 : 200).json({ ok: !late.length, late });
  } catch (err) {
    logger.error({ msg: "granot_automation.collection_deadline_check_failed", err });
    return res.status(500).json({ ok: false, error: "Granot collection deadline check failed." });
  }
});

router.all(
  "/api/cron/granot-automation-heartbeat",
  requireCronAuth,
  async (_req: Request, res: Response) => {
    try {
      const recovery = await recoverGranotRuns();
      if (recovery.recoverable && !recovery.queue_published) {
        return res.status(503).json({
          ok: false,
          error: "Granot recovery could not publish a worker wakeup.",
        });
      }
      return res.json({ ok: true, ...recovery });
    } catch {
      return res.status(500).json({
        ok: false,
        error: "Granot recovery heartbeat failed.",
      });
    }
  },
);

router.all(
  "/api/cron/granot-estimates-in-process",
  requireCronAuth,
  async (_req: Request, res: Response) => {
    const now = new Date();
    const decision = estimatesCronDecision(now), poolDuties = poolCronDuties(now);
    if (!decision.run && !poolDuties.length) {
      return res.json({ ok: true, skipped: true, reason: decision.reason });
    }
    try {
      const windows = decision.run ? await estimatesScheduledWindows(now) : [];
      const configuration = await salesOutreachConfigurationLoader.inspect();
      const poolActive = configuration.state === 'active' && poolEnabled(configuration.value);
      const runs = [];
      const slotsToDispatch:string[]=[];
      if(decision.run) {
        await createEstimatesSchedule({slotKey:decision.slotKey,lane:'all',dateWindow:decision.dateWindow,windows,initiator:estimatesCronActor(),alsoPoolRefresh:poolActive});
        slotsToDispatch.push(decision.slotKey);
      }
      for (const pool of poolActive ? poolDuties : []) {
        // ALL freezes and creates its correlated refresh once; discovery is independent.
        if (pool.lane === 'pool_discovery') {
          const discovery = await createEstimatesSchedule({
            slotKey: pool.slotKey, lane: pool.lane, dateWindow: pool.dateWindow,
            scheduledAt: new Date(Math.floor(+now / 3_600_000) * 3_600_000),
            windows: poolDiscoveryDateChunks(pool.dateWindow), initiator: estimatesCronActor(),
          });
          if (discovery.dispatched) continue;
        }
        slotsToDispatch.push(pool.slotKey);
      }
      for(const slotKey of slotsToDispatch)runs.push(...await dispatchEstimatesSchedule(slotKey));
      if(!runs.length)return res.json({ok:true,skipped:true,reason:'pool_not_enabled'});
      if (runs.every(run => run.status === 'archived')) return res.json({ ok: true, skipped: true, reason: 'already_archived' });
      const created = runs[0]!;
      if (!runs.some((run) => run.queue_published)) {
        const { claimed, run_id, status } = await runGranotWorker();
        return res.json({
          ok: true,
          skipped: false,
          run_id: created.run_id,
          run_ids: runs.map((run) => run.run_id),
          date_window: decision.run ? decision.dateWindow : poolDuties[0]?.dateWindow ?? null,
          pool_enabled: poolActive,
          local_worker: { claimed, run_id, status },
        });
      }
      return res.json({
        ok: true,
        skipped: false,
        run_id: created.run_id,
        run_ids: runs.map((run) => run.run_id),
        date_window: decision.run ? decision.dateWindow : poolDuties[0]?.dateWindow ?? null,
        pool_enabled: poolActive,
        queue_published: true,
      });
    } catch {
      return res.status(500).json({
        ok: false,
        error: "Estimates in Process cron failed.",
      });
    }
  },
);

function estimatesCronActor(): DurableActor {
  return {
    actor_type: "system",
    actor_id: GRANOT_ESTIMATES_CRON_ACTOR_ID,
    actor_label: "Estimates in Process",
    actor_role: "system",
    request_id: "granot-estimates-in-process-cron",
    origin: "vantage_admin",
  };
}

function requireCronAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) {
    res.status(500).json({ ok: false, error: "CRON_SECRET is not set" });
    return;
  }
  const authorization = req.get("authorization")?.trim();
  const provided =
    authorization?.toLowerCase().startsWith("bearer ")
      ? authorization.slice("bearer ".length).trim()
      : req.get("x-cron-secret")?.trim();
  const left = Buffer.from(provided ?? "");
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }
  next();
}

export default router;
