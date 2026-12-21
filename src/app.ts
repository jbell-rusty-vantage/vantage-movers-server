import granotRetentionCron from "./routes/granot-retention-cron.routes";
import salesIntelligenceRetirementCron from "./routes/sales-intelligence-retirement-cron.routes";
import ringcentralReceiptRetirementCron from "./routes/ringcentral-receipt-retirement-cron.routes";
import dailyOperationsEventRetirementCron from "./routes/daily-operations-event-retirement-cron.routes";
import entityChangeRetirementCron from "./routes/entity-change-retirement-cron.routes";
import commandExecutionRetirementCron from "./routes/command-execution-retirement-cron.routes";
import cors from "cors";
import express, { type Request, type Response } from "express";
import mongoose from "mongoose";
import type { Logger } from "pino";
import { MONGO_DATABASE_NAME } from "./config/domain";
import { connectMongo } from "./db";
import { logger } from "./logger";
import { httpLogger } from "./middleware/httpLogger";
import bookingReconciliationCronRoutes from "./routes/booking-reconciliation-cron.routes";
import ringCentralCronRoutes from "./routes/ringcentral-cron.routes";
import ringCentralWebhookLocalRoutes from "./routes/ringcentral-webhook-local.routes";
import ringCentralWebhookRoutes from "./routes/ringcentral-webhook.routes";
import granotWebhookRoutes from "./routes/granot-webhook.routes";
import sheetSyncCronRoutes from "./routes/sheet-sync-cron.routes";
import formIntakeRecoveryCron from "./routes/form-intake-recovery-cron.routes";
import dailyOperationsCronRoutes from "./routes/daily-operations-cron.routes";
import capacitySnapshotCronRoutes from "./routes/capacity-snapshot-cron.routes";
import bookingCompareCronRoutes from "./routes/booking-compare-cron.routes";
import leadMessagingCronRoutes from "./routes/lead-messaging-cron.routes";
import cplCorrectionCronRoutes from "./routes/cpl-correction-cron.routes";
import twilioMessageStatusRoutes from "./routes/twilio-message-status.routes";
import twilioVoiceRoutes from "./routes/twilio-voice.routes";
import v1Routes from "./routes/v1.routes";
import granotAutomationRoutes from "./routes/granot-automation.routes";
import granotAutomationCronRoutes from "./routes/granot-automation-cron.routes";
import granotLifecycleCronRoutes from "./routes/granot-lifecycle-cron.routes";
import salesIntelligenceCronRoutes from "./routes/sales-intelligence-cron.routes";
import salesOutreachRoutes from "./routes/sales-outreach.routes";
import salesOutreachCronRoutes from "./routes/sales-outreach-cron.routes";
import salesOutreachContactCronRoutes from "./routes/sales-outreach-contact-cron.routes";
import { saveSheetSyncReceiptMiddleware } from "./services/sheetSync/saveSheetSyncReceipt";


const app = express();

const corsOptions: cors.CorsOptions = {
  origin: ["https://vantagequotes.com", "https://www.vantagequotes.com"],
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type", "x-api-secret"],
  maxAge: 86400,
  optionsSuccessStatus: 204,
};

type ErrorNext = (err?: unknown) => void;

type RequestWithLogger = Request & {
  log?: Logger;
};

app.use(httpLogger);
app.use(cors(corsOptions));
app.use(express.json({ limit: "5mb" }));
app.use(express.urlencoded({ extended: true, limit: "5mb" }));
// Signed dashboard writes answer with the sheet jobs they queued (`sheet_sync`); see saveSheetSyncReceipt.ts.
app.use(saveSheetSyncReceiptMiddleware);
app.use(ringCentralWebhookRoutes);
app.use(granotWebhookRoutes);
app.use(ringCentralWebhookLocalRoutes);
app.use(ringCentralCronRoutes);
app.use(bookingReconciliationCronRoutes);
app.use(sheetSyncCronRoutes);
app.use(formIntakeRecoveryCron);
app.use(dailyOperationsCronRoutes);
app.use(capacitySnapshotCronRoutes);
app.use(bookingCompareCronRoutes);
app.use(granotRetentionCron);
app.use(salesIntelligenceRetirementCron);
app.use(ringcentralReceiptRetirementCron);
app.use(dailyOperationsEventRetirementCron);
app.use(entityChangeRetirementCron);
app.use(commandExecutionRetirementCron);
app.use(leadMessagingCronRoutes);
app.use(cplCorrectionCronRoutes);
app.use(twilioMessageStatusRoutes);
app.use(twilioVoiceRoutes);
app.use(granotAutomationCronRoutes);
app.use(granotLifecycleCronRoutes);
app.use(salesIntelligenceCronRoutes);
app.use(salesOutreachCronRoutes);
app.use(salesOutreachContactCronRoutes);
app.use(granotAutomationRoutes);
// Sales Outreach Desk (sod-v1): applies requireApiSecret, scope and requireOutreachActor itself.
app.use(salesOutreachRoutes);
app.use(v1Routes);

app.get("/", (_req: Request, res: Response) => {
  res.json({
    service: "vantage-movers-server",
    status: "ok",
    apiVersion: "v1",
  });
});

app.get("/health", (_req: Request, res: Response) => {
  res.status(200).send("ok");
});

app.get("/db", async (_req: Request, res: Response) => {
  try {
    await connectMongo();
    const ready = mongoose.connection.readyState === 1;
    res.json({
      ok: ready,
      readyState: mongoose.connection.readyState,
      host: mongoose.connection.host || null,
      name: mongoose.connection.name || null,
      expectedName: MONGO_DATABASE_NAME,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    res.status(503).json({ ok: false, error: message });
  }
});

function isMalformedBodyParseError(err: unknown): boolean {
  if (err instanceof SyntaxError) {
    return "body" in err;
  }
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const status =
    "status" in err ? (err as { status: unknown }).status : undefined;
  const type = "type" in err ? (err as { type: unknown }).type : undefined;
  return status === 400 && type === "entity.parse.failed";
}

app.use((err: unknown, req: Request, res: Response, next: ErrorNext) => {
  if (!isMalformedBodyParseError(err)) {
    return next(err);
  }
  const log = (req as RequestWithLogger).log ?? logger;
  log.warn({
    error_code: "malformed_body",
    content_type: req.headers["content-type"] ?? null,
    msg: "http.body.parse_failed",
  });
  if (res.headersSent) {
    return;
  }
  return res.status(400).json({
    ok: false,
    error: "Malformed request body",
  });
});

export default app;
