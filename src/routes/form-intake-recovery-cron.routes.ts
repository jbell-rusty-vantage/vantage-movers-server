import { Router } from "express";
import { connectMongo } from "../db";
import { logger } from "../logger";
import { drainGranotDeliveries } from "../services/crm/formLeadDelivery";
import { drainFormIntakes } from "../services/leads/formIntakeRecovery";
import { requireCronAuth } from "./sales-intelligence-cron.routes";

const router = Router();
router.get("/api/cron/form-intake-recovery", requireCronAuth, async (_req, res, next) => {
  try {
    await connectMongo();
    const [intakes, deliveries] = await Promise.allSettled([drainFormIntakes(), drainGranotDeliveries()]);
    if (intakes.status === "rejected") throw intakes.reason;
    if (deliveries.status === "rejected") throw deliveries.reason;
    logger.info({ msg: "form_intake.recovery_drain", intakes: intakes.value, deliveries: deliveries.value });
    res.json({ ok: true, intakes: intakes.value, deliveries: deliveries.value });
  } catch (error) {
    next(error);
  }
});
export default router;
