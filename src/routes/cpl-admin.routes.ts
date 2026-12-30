/**
 * Lead costs (CPL): rates, dated schedules and corrections to stored lead costs.
 * Mounted by `v1.routes.ts` behind `requireApiSecret`.
 */
import { Router, type Request, type Response } from "express";
import { connectMongo } from "../db";
import {
  requireRegistryReadActor,
  requireRegistryOwnerActor,
  listSourceGranularities,
  applySimpleCplSchedule,
  listCplSchedule,
  previewCplCorrection,
  createCplCorrection,
  getCplCorrectionJob,
  cancelCplCorrectionJob,
  createDefaultCplCorrectionDependencies,
} from "../services/operationsRegistry";
import {
  cplSnapshotQuerySchema,
  simpleCplScheduleSchema,
  cplCorrectionPreviewSchema,
  createCplCorrectionSchema,
  cancelCplCorrectionSchema,
} from "../validation/v1.validation";
import { listCplRates } from "../services/cpl/cplRate.service";
import { getValidObjectId, getVantageAuth, sendError } from "./v1RouteHelpers";

const router = Router();

router.get("/api/v1/admin/cpl-rates", handleCplRatesList);
router.get("/api/v1/admin/cpl/snapshot", handleCplSnapshot);
router.post("/api/v1/admin/cpl/simple-schedule", handleSimpleCplSchedule);
router.post(
  "/api/v1/admin/cpl-corrections/preview",
  handleCplCorrectionPreview,
);
router.post("/api/v1/admin/cpl-corrections", handleCplCorrectionCreate);
router.get("/api/v1/admin/cpl-corrections/:id", handleCplCorrectionDetail);
router.post(
  "/api/v1/admin/cpl-corrections/:id/cancel",
  handleCplCorrectionCancel,
);

async function handleCplRatesList(req: Request, res: Response) {
  try {
    await connectMongo();
    const items = await listCplRates();
    return res.json({ ok: true, data: { items } });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleCplSnapshot(req: Request, res: Response) {
  try {
    await connectMongo();
    cplSnapshotQuerySchema.parse(req.query);
    requireRegistryReadActor(req, getVantageAuth(req));
    const granularities = await listSourceGranularities();
    const now = new Date();
    const items = await Promise.all(
      granularities.map(async (granularity) => {
        const schedule = await listCplSchedule(granularity.id);
        const current = schedule.periods.find(
          (period) =>
            period.effective_from <= now &&
            (!period.effective_until || period.effective_until > now),
        );
        return {
          source_granularity: granularity,
          schedule_revision: schedule.revision,
          current_rate: current
            ? {
                status: "resolved",
                amount: current.amount_cents / 100,
                amount_cents: current.amount_cents,
                period_id: current.id,
              }
            : { status: "missing_rate", fallback_amount: 0 },
        };
      }),
    );
    return res.json({
      ok: true,
      data: { generated_at: now.toISOString(), items },
    });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSimpleCplSchedule(req: Request, res: Response) {
  try {
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = simpleCplScheduleSchema.parse(req.body);
    const data = await applySimpleCplSchedule(parsed, actor);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleCplCorrectionPreview(req: Request, res: Response) {
  try {
    await connectMongo();
    requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = cplCorrectionPreviewSchema.parse(req.body);
    const schedule = await listCplSchedule(parsed.source_granularity_id);
    const deps = createDefaultCplCorrectionDependencies({
      previewSampleLimit: parsed.sample_limit,
    });
    const preview = await previewCplCorrection(
      {
        source_granularity_id: parsed.source_granularity_id,
        target_schedule_revision: schedule.revision,
        window: {
          kind: "business_date",
          window_from_date: parsed.window_from,
          window_until_date: parsed.window_until,
        },
      },
      deps,
    );
    const data = {
      preview_hash: preview.preview_hash,
      selection: preview.selection,
      target_schedule_revision: preview.target_schedule_revision,
      impact: preview.impact,
    };
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleCplCorrectionCreate(req: Request, res: Response) {
  try {
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = createCplCorrectionSchema.parse(req.body);
    const data = await createCplCorrection(
      {
        source_granularity_id: parsed.source_granularity_id,
        target_schedule_revision: parsed.target_schedule_revision,
        preview_hash: parsed.preview_hash,
        confirm: true,
        reason: parsed.reason,
        window: {
          kind: "business_date",
          window_from_date: parsed.window_from,
          window_until_date: parsed.window_until,
        },
      },
      actor,
      createDefaultCplCorrectionDependencies(),
    );
    return res.status(202).json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleCplCorrectionDetail(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await getCplCorrectionJob(
      id,
      createDefaultCplCorrectionDependencies(),
    );
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleCplCorrectionCancel(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = cancelCplCorrectionSchema.parse(req.body);
    const data = await cancelCplCorrectionJob(
      id,
      actor,
      createDefaultCplCorrectionDependencies(),
      parsed.reason,
    );
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

export default router;
