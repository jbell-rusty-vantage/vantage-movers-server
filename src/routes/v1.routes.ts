import {
  identityEdit,
  identityKey,
  listIdentities,
  readIdentity,
  saveIdentity,
} from "../services/operationsRegistry/identities";
import { verifyFields } from "../services/googleSheets/verifyFields";
import { createSalesIntelligenceBoundaryRouter } from "./sales-intelligence-boundary.routes";
import { createSalesIntelligenceHistoryRouter } from "./sales-intelligence-history.routes";
import { createSalesIntelligenceAdminRouter } from "./sales-intelligence-admin.routes";
import { Router, type Request, type Response } from "express";
import { ZodError, type ZodType } from "zod";
import { connectMongo } from "../db";
import { withRuntimeDomainOverrides } from "../config/domain";
import { requireApiSecret } from "../middleware/requireApiSecret";
import { listGranotDeliveryIssues } from "../services/crm/formLeadDelivery";
import { isWebsiteIntake } from "../services/leads/websiteGranotRecovery";
import { createWebsiteFormWithRecovery } from "../services/leads/formIntakeRecovery";
import type { VantageAuthContext } from "../middleware/requireApiSecret";
import extensionAuthRoutes from "./extension-auth.routes";
import ringCentralRegistryRoutes from "./ringcentral-registry.routes";
import granotLifecycleAdminRoutes from "./granot-lifecycle-admin.routes";
import dailyOperationsAdminRoutes from "./daily-operations-admin.routes";
import insightsAdminRoutes from "./insights-admin.routes";
import bookingCompareAdminRoutes from "./booking-compare-admin.routes";
import { requireOwnerBookingFields } from "../middleware/requireOwnerBookingFields";
import systemsAdminRoutes from "./systems-admin.routes";
import jobNumberTimelineAdminRoutes from "./job-number-timeline-admin.routes";
import extensionUsersAdminRoutes from "./extension-users-admin.routes";
import adminInviteEmailInternalRoutes from "./admin-invite-email-internal.routes";
import { createExtensionGranotApplyRouter } from "./extension-granot-apply.routes";
import { createTariffAdjustmentsRouter } from "./tariff-adjustments.routes";
import { searchFormLeads } from "../services/formLeadSearch.service";
import {
  resolveGranotFormLead,
  type GranotFormLeadLike,
} from "../services/granotHttpCollector/granotFormLeadMatcher";
import { searchCallLeads } from "../services/callLeadSearch.service";
import { browseCallLeads, browseFormLeads } from "../services/search";
import { previewCallLeadEnrichment } from "../services/callLeadEnrichment.service";
import { previewBookedCallLeadReconciliation } from "../services/bookedCallLeadReconciliation.service";
import { sanitizeFormLeadBodyPreview } from "../utils/logging/sanitizeFormLeadForLog";
import {
  findFormLeadForEnrichment,
  findAllBookedLeads,
  findAllCancelledLeads,
  V1ServiceError,
} from "../services/v1.service";
import {
  existingWriteContextFromRequest,
  runExistingCreateBookedLeadFromSource,
  runExistingCreateBookingFromLead,
  runExistingCreateCancellation,
  runExistingCreateFormLead,
  runExistingCreateLeadlessBooking,
  runExistingCreateReferralBooking,
  runExistingDeleteBookedLead,
  runExistingDeleteCallLead,
  runExistingDeleteCancelledLead,
  runExistingDeleteFormLead,
  runExistingUpdateBookedLead,
  runExistingUpdateCancelledLead,
  runExistingUpdateSourceOwnedLead,
} from "../services/domainCommands";
import {
  getBookingLeadReconciliationCase,
  getEmployeeBookingOptions,
  listBookingLeadReconciliationCases,
  pendingBookingCaseCount,
  refreshBookingLeadCandidates,
  reopenBookingLeadReconciliation,
  resolveBookingLeadReconciliation,
  searchBookingLeadCandidates,
  submitEmployeeBooking,
  updatePendingEmployeeBooking,
} from "../services/employeeBookings";
import { AppError } from "../services/errors";
import {
  getRegistryOverview,
  getRegistryHealth,
  listRegistryChanges,
  listLeadSourceProjections,
  getLeadSourceProjection,
  createLeadSourceSetup,
  previewLeadSourceSetup,
  requireRegistryReadActor,
  requireRegistryOwnerActor,
} from "../services/operationsRegistry";
import {
  bookingLeadCandidateSearchSchema,
  bookingLeadReconciliationListQuerySchema,
  createBookedLeadFromSourceSchema,
  createBookedLeadSchema,
  createCancelledLeadSchema,
  createEmployeeBookingSubmissionSchema,
  createFormLeadSchema,
  createReferralBookingSchema,
  createLeadlessBookingSchema,
  analyticsQuerySchema,
  overviewQuerySchema,
  adminBrowseQuerySchema,
  adminSearchQuerySchema,
  leadSourceSetupCommandSchema,
  leadSourceListQuerySchema,
  leadSourceDetailQuerySchema,
  listMovingCarriersQuerySchema,
  movingCarrierCreateSchema,
  movingCarrierImportSchema,
  movingCarrierUpdateSchema,
  sheetSyncJobsQuerySchema,
  sheetSyncRecordStatusQuerySchema,
  sheetSyncJobStatusQuerySchema,
  deleteSheetReceiptQuerySchema,
  sheetSyncQueueQuerySchema,
  sheetSyncRunsQuerySchema,
  sheetSyncRetrySchema,
  sheetContainsSchema,
  adminTestimonialsQuerySchema,
  listTestimonialsQuerySchema,
  bookedCallLeadReconciliationBatchSchema,
  browseCallLeadsQuerySchema,
  browseFormLeadsQuerySchema,
  callLeadEnrichmentBatchSchema,
  refreshBookingLeadCandidatesSchema,
  reopenBookingLeadReconciliationSchema,
  resolveBookingLeadReconciliationSchema,
  searchCallLeadsSchema,
  searchFormLeadsSchema,
  granotDeliveryIssuesQuerySchema,
  resolveGranotFormLeadSchema,
  updatePendingEmployeeBookingSchema,
  updateBookedLeadSchema,
  updateCallLeadSchema,
  updateCancelledLeadSchema,
  updateFormLeadSchema,
  registryChangesQuerySchema,
  registryOverviewQuerySchema,
  registryHealthQuerySchema,
} from "../validation/v1.validation";
import {
  browseAdminResource,
  checkSheetContains,
  exportAdminResourceCsv,
  getAdminFacets,
  getAdminResourceDetail,
  getRecordSheetStatus,
  getSheetSyncJobStatuses,
  getSheetSyncQueue,
  getSheetSyncHealth,
  getSheetSyncRunDetail,
  globalAdminSearch,
  listSheetSyncJobs,
  listSheetSyncRuns,
  retrySheetSyncJobs,
  type AdminResource,
} from "../services/admin";
import { getAnalyticsReport, getOverviewReport } from "../services/analytics";
import {
  getAdminTestimonial,
  listAdminTestimonialReviewerNames,
  listAdminTestimonials,
  listTestimonials,
} from "../services/testimonials";
import {
  createMovingCarrier,
  importMovingCarriersFromCsv,
  listMovingCarriers,
  updateMovingCarrier,
} from "../services/movingCarriers";
import {
  getValidObjectId,
  getVantageAuth,
  requestId,
  requestLogger,
  requestOriginalUrl,
  requestPath,
  requireOwnerActor,
  sendError,
} from "./v1RouteHelpers";
import catalogAdminRoutes from "./catalog-admin.routes";
import cplAdminRoutes from "./cpl-admin.routes";
import leadSourcesAdminRoutes from "./lead-sources-admin.routes";

const router = Router();

router.use(extensionAuthRoutes);
router.use("/api/v1", requireApiSecret);
// Canonical history reads (MCP general endpoint) sit behind the broad secret only.
router.use(createSalesIntelligenceHistoryRouter());
router.use(createSalesIntelligenceBoundaryRouter());
// CSI-04 Owner reads and the rebuild command; mounted after the CSI boundary (flag + Owner + scope).
router.use(createSalesIntelligenceAdminRouter());
router.use(ringCentralRegistryRoutes);
router.use(granotLifecycleAdminRoutes);
router.use(dailyOperationsAdminRoutes);
router.use(insightsAdminRoutes);
router.use(systemsAdminRoutes);
router.use(bookingCompareAdminRoutes);
router.use(jobNumberTimelineAdminRoutes);
router.use(extensionUsersAdminRoutes);
// S8-USERS: signed-Owner internal send of an Admin user invite email.
router.use(adminInviteEmailInternalRoutes);

const adminResources = [
  "form-leads",
  "call-leads",
  "booked-leads",
  "cancelled-leads",
] as const satisfies readonly AdminResource[];

router.get("/api/v1/admin/search", handleAdminSearch);
router.get("/api/v1/admin/facets", handleAdminFacets);
router.use(catalogAdminRoutes);
router.use(cplAdminRoutes);
router.use(leadSourcesAdminRoutes);
router.get("/api/v1/admin/testimonials", handleAdminTestimonialsList);
router.get(
  "/api/v1/admin/testimonials/reviewer-names",
  handleAdminTestimonialReviewerNames,
);
router.get("/api/v1/admin/testimonials/:id", handleAdminTestimonialDetail);
router.get("/api/v1/admin/moving-carriers", handleMovingCarriersList);
router.post("/api/v1/admin/moving-carriers", handleMovingCarrierCreate);
router.post("/api/v1/admin/moving-carriers/import", handleMovingCarrierImport);
router.patch("/api/v1/admin/moving-carriers/:id", handleMovingCarrierUpdate);
for (const resource of adminResources) {
  router.get(`/api/v1/admin/${resource}`, handleAdminBrowse(resource));
  router.get(`/api/v1/admin/${resource}/:id`, handleAdminDetail(resource));
  router.get(
    `/api/v1/admin/exports/${resource}.csv`,
    handleAdminExport(resource),
  );
}
// The daily Owner report (vantage-critical-alerts) reads summary; Today › Money reads overview.
router.get("/api/v1/admin/analytics/summary", handleAnalyticsSummary());
router.get("/api/v1/admin/analytics/overview", handleOverviewReport());

router.get("/api/v1/admin/operations-registry/identities", async(req,res)=>{
  try {
    requireRegistryReadActor(req,getVantageAuth(req));
    await connectMongo();
    const data=Object.keys(req.query).length?await readIdentity(identityKey.parse(req.query)):await listIdentities();
    return res.set("Cache-Control","private, no-store").json({ok:true,data});
  }catch(error){return sendError(req,res,error);}
});
router.patch("/api/v1/admin/operations-registry/identities", async(req,res)=>{
  try {
    const actor=requireRegistryOwnerActor(req,getVantageAuth(req));
    const input=identityEdit.parse(req.body);
    await connectMongo();
    return res.json({ok:true,data:await saveIdentity(input,actor)});
  }catch(error){return sendError(req,res,error);}
});
router.get("/api/v1/admin/sheet-sync/health", handleSheetSyncHealth);
router.get("/api/v1/admin/sheet-sync/jobs", handleSheetSyncJobs);
router.get("/api/v1/admin/sheet-sync/record-status", handleSheetSyncRecordStatus);
router.get("/api/v1/admin/sheet-sync/job-status", handleSheetSyncJobStatus);
router.get("/api/v1/admin/sheet-sync/queue", handleSheetSyncQueue);
router.get("/api/v1/admin/sheet-sync/runs", handleSheetSyncRuns);
router.get("/api/v1/admin/sheet-sync/runs/:id", handleSheetSyncRunDetail);
router.post("/api/v1/admin/sheet-sync/retry", handleSheetSyncRetry);
router.post("/api/v1/admin/sheet-sync/contains", handleSheetContains);
router.post("/api/v1/admin/sheet-sync/verify", async (req, res) => {
  try {
    requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = sheetContainsSchema.parse(req.body);
    await connectMongo();
    return res.set("Cache-Control", "no-store").json({ ok: true, data: await verifyFields(parsed) });
  } catch (error) {
    return sendError(req, res, error);
  }
});
router.get("/api/v1/admin/booking-lead-reconciliations/pending-count", async (req, res) => {
  try {
    requireRegistryOwnerActor(req, getVantageAuth(req));
    await connectMongo();
    return res.set("Cache-Control", "no-store").json({ ok: true, data: await pendingBookingCaseCount() });
  } catch (error) {
    return sendError(req, res, error);
  }
});
router.get(
  "/api/v1/admin/booking-lead-reconciliations",
  handleBookingLeadReconciliationsList,
);
router.get(
  "/api/v1/admin/booking-lead-reconciliations/:id",
  handleBookingLeadReconciliationDetail,
);
router.post(
  "/api/v1/admin/booking-lead-reconciliations/:id/candidates/search",
  handleBookingLeadCandidateSearch,
);
router.post(
  "/api/v1/admin/booking-lead-reconciliations/:id/candidates/refresh",
  handleBookingLeadCandidateRefresh,
);
router.patch(
  "/api/v1/admin/booking-lead-reconciliations/:id/booking",
  handlePendingEmployeeBookingUpdate,
);
router.post(
  "/api/v1/admin/booking-lead-reconciliations/:id/resolve",
  handleBookingLeadReconciliationResolve,
);
router.post(
  "/api/v1/admin/booking-lead-reconciliations/:id/reopen",
  handleBookingLeadReconciliationReopen,
);

router.get(
  "/api/v1/admin/operations-registry/overview",
  handleOperationsRegistryOverview,
);
router.get(
  "/api/v1/admin/operations-registry/lead-sources",
  handleLeadSourceProjectionList,
);
router.get(
  "/api/v1/admin/operations-registry/lead-sources/:id",
  handleLeadSourceProjectionDetail,
);
router.post(
  "/api/v1/admin/operations-registry/lead-source-setups/preview",
  handleLeadSourceSetupPreview,
);
router.post(
  "/api/v1/admin/operations-registry/lead-source-setups",
  handleLeadSourceSetupCreate,
);
router.get(
  "/api/v1/admin/operations-registry/health",
  handleOperationsRegistryHealth,
);
router.get(
  "/api/v1/admin/operations-registry/changes",
  handleOperationsRegistryChanges,
);

router.get("/api/v1/form-leads", handleBrowseFormLeads);
router.post("/api/v1/form-leads/granot-match", handleResolveGranotFormLead);
// Before `:id`. Platform secret or Owner only: scoped keys must list a route to reach it.
router.get("/api/v1/form-leads/granot-delivery-issues", handleGranotDeliveryIssues);
router.get("/api/v1/form-leads/:id", handleFindOne(findFormLeadForEnrichment));
router.post("/api/v1/form-leads/search", handleSearchFormLeads);
router.post("/api/v1/create-form-test", handleCreateFormLeadTest);
router.post("/api/v1/form-leads", handleCreateFormLead);
router.use(createTariffAdjustmentsRouter());
router.use(createExtensionGranotApplyRouter());
router.patch("/api/v1/form-leads/:id", handleUpdateFormLead);
router.delete(
  "/api/v1/form-leads/:id",
  handleCanonicalDelete("deleteFormLead", (id, cascade, context) =>
    runExistingDeleteFormLead({ lead_id: id, cascade, context }),
  ),
);

router.get("/api/v1/call-leads", handleBrowseCallLeads);
router.post("/api/v1/call-leads/search", handleSearchCallLeads);
router.post(
  "/api/v1/call-leads/enrichment/preview",
  handleCallLeadEnrichmentPreview,
);
router.post(
  "/api/v1/call-leads/booked-reconciliation/preview",
  handleBookedCallLeadReconciliationPreview,
);
router.patch(
  "/api/v1/call-leads/:id",
  handleCanonicalUpdate(
    updateCallLeadSchema,
    "updateSourceOwnedLead",
    async (id, patch, context) =>
      (
        await runExistingUpdateSourceOwnedLead({
          lead_model: "CallLead",
          lead_id: id,
          patch,
          context,
        })
      ).data,
  ),
);
router.delete(
  "/api/v1/call-leads/:id",
  handleCanonicalDelete("deleteCallLead", (id, cascade, context) =>
    runExistingDeleteCallLead({ lead_id: id, cascade, context }),
  ),
);

router.get("/api/v1/booked-leads", handleFindAll(findAllBookedLeads));
router.post(
  "/api/v1/booked-leads",
  handleCanonicalCreate(
    createBookedLeadSchema,
    "createBookingFromLead",
    async (data, context) =>
      (await runExistingCreateBookingFromLead({ data, context })).data,
  ),
);
router.post(
  "/api/v1/booked-leads/from-source",
  handleCanonicalCreate(
    createBookedLeadFromSourceSchema,
    "createBookingFromLead",
    async (data, context) =>
      (await runExistingCreateBookedLeadFromSource({ data, context })).data,
  ),
);
router.post(
  "/api/v1/referral-bookings",
  handleCanonicalCreate(
    createReferralBookingSchema,
    "createExistingReferralBooking",
    async (data, context) =>
      (await runExistingCreateReferralBooking({ data, context })).data,
  ),
);
router.post(
  "/api/v1/leadless-bookings",
  handleCanonicalCreate(
    createLeadlessBookingSchema,
    "createLeadlessBooking",
    async (data, context) =>
      (await runExistingCreateLeadlessBooking({ data, context })).data,
  ),
);
router.get("/api/v1/employee-booking-options", handleEmployeeBookingOptions);
router.post(
  "/api/v1/employee-booking-submissions",
  handleEmployeeBookingSubmission,
);
router.patch(
  "/api/v1/booked-leads/:id",
  requireOwnerBookingFields,
  handleCanonicalUpdate(
    updateBookedLeadSchema,
    "updateBookedLead",
    async (id, patch, context) =>
      (await runExistingUpdateBookedLead({ booking_id: id, patch, context }))
        .data,
  ),
);
router.delete(
  "/api/v1/booked-leads/:id",
  handleCanonicalDelete("deleteBookedLead", (id, cascade, context) =>
    runExistingDeleteBookedLead({ booking_id: id, cascade, context }),
  ),
);

router.get("/api/v1/cancelled-leads", handleFindAll(findAllCancelledLeads));
router.post(
  "/api/v1/cancelled-leads",
  handleCanonicalCreate(
    createCancelledLeadSchema,
    "createCancellation",
    async (data, context) =>
      (await runExistingCreateCancellation({ data, context })).data,
  ),
);
router.patch(
  "/api/v1/cancelled-leads/:id",
  handleCanonicalUpdate(
    updateCancelledLeadSchema,
    "updateCancelledLead",
    async (id, patch, context) =>
      (
        await runExistingUpdateCancelledLead({
          cancellation_id: id,
          patch,
          context,
        })
      ).data,
  ),
);
router.delete(
  "/api/v1/cancelled-leads/:id",
  handleCanonicalDelete("deleteCancelledLead", (id, _cascade, context) =>
    runExistingDeleteCancelledLead({ cancellation_id: id, context }),
  ),
);

router.get("/api/v1/testimonials", handleListTestimonials);
router.get("/api/v1/moving-carriers", handleMovingCarriersList);

function handleFindAll(findAll: () => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      await connectMongo();
      const data = await findAll();
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleAdminBrowse(resource: AdminResource) {
  return async (req: Request, res: Response) => {
    try {
      const parsed = adminBrowseQuerySchema.parse(req.query);
      await connectMongo();
      const data = await browseAdminResource(resource, parsed);
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleAdminDetail(resource: AdminResource) {
  return async (req: Request, res: Response) => {
    try {
      const id = getValidObjectId(req);
      adminBrowseQuerySchema.pick({ database_scope: true }).parse(req.query);
      await connectMongo();
      const data = await getAdminResourceDetail(resource, id);
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

async function handleAdminSearch(req: Request, res: Response) {
  try {
    const parsed = adminSearchQuerySchema.parse(req.query);
    await connectMongo();
    const data = await globalAdminSearch(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleAdminFacets(req: Request, res: Response) {
  try {
    adminBrowseQuerySchema.pick({ database_scope: true }).parse(req.query);
    await connectMongo();
    const data = await getAdminFacets();
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

function handleAdminExport(resource: AdminResource) {
  return async (req: Request, res: Response) => {
    try {
      const parsed = adminBrowseQuerySchema.parse(req.query);
      await connectMongo();
      const data = await exportAdminResourceCsv(resource, parsed);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${data.filename}"`,
      );
      return res.status(200).send(data.csv);
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

async function handleSheetSyncHealth(req: Request, res: Response) {
  try {
    await connectMongo();
    const data = await getSheetSyncHealth();
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleLeadSourceProjectionList(req: Request, res: Response) {
  try {
    leadSourceListQuerySchema.parse(req.query);
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await listLeadSourceProjections();
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleLeadSourceProjectionDetail(req: Request, res: Response) {
  try {
    leadSourceDetailQuerySchema.parse(req.query);
    const id = getValidObjectId(req);
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await getLeadSourceProjection(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleLeadSourceSetupPreview(req: Request, res: Response) {
  try {
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = leadSourceSetupCommandSchema.parse(req.body);
    const data = await previewLeadSourceSetup(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleLeadSourceSetupCreate(req: Request, res: Response) {
  try {
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = leadSourceSetupCommandSchema.parse(req.body);
    const data = await createLeadSourceSetup(parsed, actor);
    return res.status(201).json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleOperationsRegistryOverview(req: Request, res: Response) {
  try {
    registryOverviewQuerySchema.parse(req.query);
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await getRegistryOverview();
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleOperationsRegistryHealth(req: Request, res: Response) {
  try {
    registryHealthQuerySchema.parse(req.query);
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await getRegistryHealth();
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleOperationsRegistryChanges(req: Request, res: Response) {
  try {
    const parsed = registryChangesQuerySchema.parse(req.query);
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await listRegistryChanges(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSheetSyncJobs(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = sheetSyncJobsQuerySchema.parse(req.query);
    const data = await listSheetSyncJobs(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

/** Write receipt for one saved record. Signed Owner or Admin dashboard actor only. */
async function handleSheetSyncRecordStatus(req: Request, res: Response) {
  try {
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = sheetSyncRecordStatusQuerySchema.parse(req.query);
    await connectMongo();
    const data = await getRecordSheetStatus(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

/** Status of the jobs a save answered with (`sheet_sync.jobs`). Signed Owner or Admin dashboard actor only. */
async function handleSheetSyncJobStatus(req: Request, res: Response) {
  try {
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = sheetSyncJobStatusQuerySchema.parse(req.query);
    await connectMongo();
    const data = await getSheetSyncJobStatuses(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

/** The read-only Sheet queue tab (sanitized). Signed Owner or Admin dashboard actor only. */
async function handleSheetSyncQueue(req: Request, res: Response) {
  try {
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = sheetSyncQueueQuerySchema.parse(req.query);
    await connectMongo();
    const data = await getSheetSyncQueue(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSheetSyncRuns(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = sheetSyncRunsQuerySchema.parse(req.query);
    const data = await listSheetSyncRuns(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSheetSyncRunDetail(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const data = await getSheetSyncRunDetail(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSheetSyncRetry(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = sheetSyncRetrySchema.parse(req.body);
    const data = await retrySheetSyncJobs(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSheetContains(req: Request, res: Response) {
  try {
    requireOwnerActor(req);
    await connectMongo();
    const parsed = sheetContainsSchema.parse(req.body);
    const data = await checkSheetContains(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

function handleOverviewReport() {
  return async (req: Request, res: Response) => {
    try {
      overviewQuerySchema.parse(req.query);
      await connectMongo();
      const data = await getOverviewReport();
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleAnalyticsSummary() {
  return async (req: Request, res: Response) => {
    try {
      const parsed = analyticsQuerySchema.parse(req.query);
      await connectMongo();
      const data = await getAnalyticsReport("summary", parsed);
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleFindOne(findOne: (id: string) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      const id = getValidObjectId(req);
      await connectMongo();
      const data = await findOne(id);
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleCanonicalCreate<T>(
  schema: ZodType<T>,
  commandName: string,
  create: (
    input: T,
    context: import("../services/domainCommands").CanonicalCommandContext,
  ) => Promise<unknown>,
) {
  return async (req: Request, res: Response) => {
    try {
      await connectMongo();
      const parsed = schema.parse(req.body);
      const data = await create(
        parsed,
        existingWriteContextFromRequest({
          req,
          command_name: commandName,
          payload: parsed,
        }),
      );
      return res.status(201).json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleCanonicalUpdate<T>(
  schema: ZodType<T>,
  commandName: string,
  update: (
    id: string,
    input: T,
    context: import("../services/domainCommands").CanonicalCommandContext,
  ) => Promise<unknown>,
) {
  return async (req: Request, res: Response) => {
    try {
      const id = getValidObjectId(req);
      await connectMongo();
      const parsed = schema.parse(req.body);
      const data = await update(
        id,
        parsed,
        existingWriteContextFromRequest({
          req,
          command_name: commandName,
          payload: parsed,
          resource_id: id,
        }),
      );
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleCanonicalDelete(
  commandName: string,
  remove: (
    id: string,
    cascade: boolean,
    context: import("../services/domainCommands").CanonicalCommandContext,
  ) => Promise<unknown>,
) {
  return async (req: Request, res: Response) => {
    try {
      const id = getValidObjectId(req);
      await connectMongo();
      const cascade = req.query.cascade === "true";
      // Opt-in for the dashboard receipt (validated before the delete runs): a JSON answer can carry the
      // delete's sheet jobs (`sheet_sync`).
      const { sheet_receipt } = deleteSheetReceiptQuerySchema.parse(req.query);
      await remove(
        id,
        cascade,
        existingWriteContextFromRequest({
          req,
          command_name: commandName,
          payload: { id, cascade },
          resource_id: id,
        }),
      );
      if (sheet_receipt === "true") {
        return res.status(200).json({ ok: true, data: { deleted: true, id } });
      }
      return res.status(204).send();
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

async function handleSearchFormLeads(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = searchFormLeadsSchema.parse(req.body);
    const data = await searchFormLeads(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleGranotDeliveryIssues(req: Request, res: Response) {
  try {
    const { since } = granotDeliveryIssuesQuerySchema.parse(req.query);
    await connectMongo();
    return res.json({ ok: true, data: { since: since.toISOString(), items: await listGranotDeliveryIssues(since) } });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleResolveGranotFormLead(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = resolveGranotFormLeadSchema.parse(req.body);
    const result = await resolveGranotFormLead(parsed);
    return res.json({
      ok: true,
      data:
        result.status === "found"
          ? {
              ...result,
              lead: serializeGranotFormLead(result.lead),
            }
          : result,
    });
  } catch (error) {
    return sendError(req, res, error);
  }
}

function serializeGranotFormLead(lead: GranotFormLeadLike) {
  return {
    _id: String(lead._id),
    ref_no: lead.ref_no,
    source_company: lead.source_company,
    quoted: lead.quoted,
    cubic_feet: lead.cubic_feet,
    pickup_city: lead.pickup_city,
    pickup_zip: lead.pickup_zip,
    pickup_state: lead.pickup_state,
    delivery_city: lead.delivery_city,
    destination_zip: lead.destination_zip,
    delivery_state: lead.delivery_state,
    booked: lead.booked ? String(lead.booked) : null,
    duplicate: lead.duplicate === true,
    receiver_agent: lead.receiver_agent ? String(lead.receiver_agent) : null,
    receiver_agent_name_snapshot: lead.receiver_agent_name_snapshot,
    receiver_agent_source: lead.receiver_agent_source,
    receiver_agent_source_value: lead.receiver_agent_source_value,
  };
}

async function handleSearchCallLeads(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = searchCallLeadsSchema.parse(req.body);
    const data = await searchCallLeads(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleBrowseFormLeads(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = browseFormLeadsQuerySchema.parse(req.query);
    const data = await browseFormLeads(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleBrowseCallLeads(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = browseCallLeadsQuerySchema.parse(req.query);
    const data = await browseCallLeads(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleListTestimonials(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = listTestimonialsQuerySchema.parse(req.query);
    const data = await listTestimonials(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleAdminTestimonialsList(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = adminTestimonialsQuerySchema.parse(req.query);
    const data = await listAdminTestimonials(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleAdminTestimonialDetail(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const data = await getAdminTestimonial(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleAdminTestimonialReviewerNames(
  _req: Request,
  res: Response,
) {
  try {
    await connectMongo();
    const data = await listAdminTestimonialReviewerNames();
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(_req, res, error);
  }
}

async function handleMovingCarriersList(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = listMovingCarriersQuerySchema.parse(req.query);
    const data = await listMovingCarriers(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleMovingCarrierCreate(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = movingCarrierCreateSchema.parse(req.body);
    const data = await createMovingCarrier(parsed);
    return res.status(201).json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleMovingCarrierUpdate(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const parsed = movingCarrierUpdateSchema.parse(req.body);
    const data = await updateMovingCarrier(id, parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleMovingCarrierImport(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = movingCarrierImportSchema.parse(req.body);
    const data = await importMovingCarriersFromCsv(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleCallLeadEnrichmentPreview(req: Request, res: Response) {
  try {
    await connectMongo();
    const parsed = callLeadEnrichmentBatchSchema.parse(req.body);
    const data = await previewCallLeadEnrichment(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleBookedCallLeadReconciliationPreview(
  req: Request,
  res: Response,
) {
  try {
    await connectMongo();
    const parsed = bookedCallLeadReconciliationBatchSchema.parse(req.body);
    const data = await previewBookedCallLeadReconciliation(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleCreateFormLead(req: Request, res: Response) {
  return handleCreateFormLeadRequest(req, res, {
    logPrefix: "form_lead",
  });
}

async function handleCreateFormLeadTest(req: Request, res: Response) {
  return withRuntimeDomainOverrides(
    { testMode: true, sheetSyncMode: "legacy" },
    () =>
      handleCreateFormLeadRequest(req, res, {
        logPrefix: "form_lead_test",
      }),
  );
}

async function handleCreateFormLeadRequest(
  req: Request,
  res: Response,
  options: { logPrefix: "form_lead" | "form_lead_test" },
) {
  const { logPrefix } = options;
  const log = requestLogger(req);
  const rid = requestId(req);

  log.info({
    msg: `${logPrefix}.request.received`,
    requestId: rid,
    method: req.method,
    path: requestPath(req),
    originalUrl: requestOriginalUrl(req),
    origin: req.headers.origin ?? null,
    contentType: req.headers["content-type"] ?? null,
    contentLength: req.headers["content-length"] ?? null,
    userAgent: req.headers["user-agent"] ?? null,
  });

  const rawBody = req.body;
  const bodyKeys =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? Object.keys(rawBody as Record<string, unknown>)
      : [];

  log.info({
    msg: `${logPrefix}.request.body_keys`,
    requestId: rid,
    keys: bodyKeys,
  });

  log.info({
    msg: `${logPrefix}.request.payload_preview`,
    requestId: rid,
    preview: sanitizeFormLeadBodyPreview(rawBody),
  });

  try {
    const parsed = createFormLeadSchema.parse(req.body);
    log.info({
      msg: `${logPrefix}.validation.ok`,
      requestId: rid,
      fields: Object.keys(parsed),
    });
    const intake = { data: parsed, context: existingWriteContextFromRequest({
      req, command_name: "createFormLead", payload: parsed,
    }) };
    const recoverable = logPrefix === "form_lead" && isWebsiteIntake(intake);
    const outcome = recoverable
      ? await createWebsiteFormWithRecovery(intake)
      : { kind: "created" as const, data: (await runExistingCreateFormLead(intake)).data };
    if (outcome.kind !== "created") {
      return res.status(202).json({ ok: true, data: { capture_status: outcome.kind, receipt_id: outcome.receipt } });
    }
    const data = outcome.data;
    const leadId = data.lead._id.toString();
    log.info({
      msg: `${logPrefix}.created`,
      requestId: rid,
      leadId,
      email: data.lead.email,
      phone_number: data.lead.phone_number,
      sheetSyncStatus: data.sheet_sync_status,
      crmSyncStatus: data.crm_sync_status,
      crmCompanyLabel: data.crm_company_label,
      crmResponse: data.crm_response,
      messagingStatus: data.messaging_status,
      leadMessageId: data.lead_message_id,
    });
    return res.status(201).json({ ok: true, data });
  } catch (error) {
    if (error instanceof ZodError) {
      log.warn({
        msg: `${logPrefix}.validation.failed`,
        requestId: rid,
        issues: error.issues.map((issue) => ({
          path: issue.path,
          code: issue.code,
          message: issue.message,
        })),
      });
      return sendError(req, res, error);
    }

    // Covers both legacy `V1ServiceError` throws and the new typed
    // `AppError` subclasses (`NotFoundError`, `ConflictError`, ...) the
    // form-lead service migrated to. Without this, typed errors would
    // skip the structured warn-level log below and only surface as a
    // generic creation-failure error line.
    if (error instanceof AppError) {
      log.warn({
        msg: `${logPrefix}.service.error`,
        requestId: rid,
        statusCode: error.statusCode,
        errorCode: error.code,
        errorName: error.name,
        message: error.message,
        ...(error.metadata ? { metadata: error.metadata } : {}),
      });
      return sendError(req, res, error);
    }

    log.error(
      {
        err: error,
        msg: `${logPrefix}.create.failed`,
        requestId: rid,
      },
      "Form lead creation failed",
    );
    return sendError(req, res, error);
  }
}

async function handleUpdateFormLead(req: Request, res: Response) {
  const log = requestLogger(req);
  const rid = requestId(req);

  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const parsed = updateFormLeadSchema.parse(req.body);
    const lead = (
      await runExistingUpdateSourceOwnedLead({
        lead_model: "FormLead",
        lead_id: id,
        patch: parsed,
        context: existingWriteContextFromRequest({
          req,
          command_name: "updateSourceOwnedLead",
          payload: parsed,
          resource_id: id,
        }),
      })
    ).data;
    const updatedLead = lead as { email?: string; phone_number?: string };
    log.info({
      msg: "form_lead.updated",
      requestId: rid,
      leadId: id,
      email: updatedLead.email,
      phone_number: updatedLead.phone_number,
      updatedFields: Object.keys(parsed),
    });
    return res.json({ ok: true, data: lead });
  } catch (error) {
    return sendError(req, res, error);
  }
}

export function buildGranotSyncExpectedFilter(
  patch: Record<string, unknown>,
  sourceCompany: string,
  expectedSnapshot: Record<string, unknown>,
): Record<string, unknown> {
  const clauses: Record<string, unknown>[] = [];
  for (const field of ["pickup_city", "delivery_city"]) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) {
      clauses.push({ [field]: { $in: [null, ""] } });
    }
  }
  for (const field of ["pickup_state", "delivery_state"]) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) {
      clauses.push({ [field]: { $in: [null, "", "not_found"] } });
    }
  }
  for (const field of ["pickup_zip", "destination_zip"]) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) {
      clauses.push({
        $or: [
          { [field]: { $in: [null, ""] } },
          { [field]: { $regex: /^0+$/ } },
        ],
      });
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "receiver_agent")) {
    clauses.push({ receiver_agent: null });
  }
  return {
    source_company: sourceCompany,
    duplicate: { $ne: true },
    ...expectedSnapshot,
    ...(clauses.length > 0 ? { $and: clauses } : {}),
  };
}

async function handleEmployeeBookingOptions(req: Request, res: Response) {
  try {
    const auth = (req as Request & { vantageAuth?: VantageAuthContext })
      .vantageAuth;
    if (auth?.kind !== "secret") {
      throw new V1ServiceError("Forbidden", 403);
    }
    await connectMongo();
    const data = await getEmployeeBookingOptions();
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleEmployeeBookingSubmission(req: Request, res: Response) {
  try {
    const auth = (req as Request & { vantageAuth?: VantageAuthContext })
      .vantageAuth;
    if (auth?.kind !== "secret") {
      throw new V1ServiceError("Forbidden", 403);
    }
    await connectMongo();
    const parsed = createEmployeeBookingSubmissionSchema.parse(req.body);
    const clientKeyHash = req.header("x-public-client-key-hash")?.trim();
    if (!clientKeyHash || !/^[a-f0-9]{64}$/i.test(clientKeyHash)) {
      throw new V1ServiceError(
        "A valid public client identifier is required",
        400,
      );
    }
    const data = await submitEmployeeBooking(parsed, {
      clientKeyHash,
    });
    return res.status(data.statusCode).json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleBookingLeadReconciliationsList(
  req: Request,
  res: Response,
) {
  try {
    requireOwnerActor(req);
    await connectMongo();
    const parsed = bookingLeadReconciliationListQuerySchema.parse(req.query);
    const data = await listBookingLeadReconciliationCases(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleBookingLeadReconciliationDetail(
  req: Request,
  res: Response,
) {
  try {
    requireOwnerActor(req);
    const id = getValidObjectId(req);
    await connectMongo();
    const data = await getBookingLeadReconciliationCase(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleBookingLeadCandidateSearch(req: Request, res: Response) {
  try {
    requireOwnerActor(req);
    const id = getValidObjectId(req);
    await connectMongo();
    const parsed = bookingLeadCandidateSearchSchema.parse(req.body);
    const data = await searchBookingLeadCandidates(id, parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleBookingLeadCandidateRefresh(req: Request, res: Response) {
  try {
    const actor = requireOwnerActor(req);
    const id = getValidObjectId(req);
    await connectMongo();
    const parsed = refreshBookingLeadCandidatesSchema.parse(req.body);
    const data = await refreshBookingLeadCandidates(id, parsed, actor);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handlePendingEmployeeBookingUpdate(req: Request, res: Response) {
  try {
    const actor = requireOwnerActor(req);
    const id = getValidObjectId(req);
    await connectMongo();
    const parsed = updatePendingEmployeeBookingSchema.parse(req.body);
    const data = await updatePendingEmployeeBooking(id, parsed, actor);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleBookingLeadReconciliationResolve(
  req: Request,
  res: Response,
) {
  try {
    const actor = requireOwnerActor(req);
    const id = getValidObjectId(req);
    await connectMongo();
    const parsed = resolveBookingLeadReconciliationSchema.parse(req.body);
    const data = await resolveBookingLeadReconciliation(id, parsed, actor);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleBookingLeadReconciliationReopen(
  req: Request,
  res: Response,
) {
  try {
    const actor = requireOwnerActor(req);
    const id = getValidObjectId(req);
    await connectMongo();
    const parsed = reopenBookingLeadReconciliationSchema.parse(req.body);
    const data = await reopenBookingLeadReconciliation(id, parsed, actor);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

export default router;
