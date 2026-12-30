/**
 * v1 validation compatibility barrel.
 *
 * The domain-specific schemas, refinements, and inferred types now live in
 * `api/validation/v1/`, organized to mirror the service folders:
 *
 *   - `v1/common.ts`            -> shared scalar zod schemas and the generic
 *                                  `requireAtLeastOne` refinement
 *   - `v1/leads.validation.ts`  -> services/leads + services/search
 *   - `v1/bookings.validation.ts` -> services/bookings + services/agents
 *   - `v1/cancellations.validation.ts` -> services/cancellations
 *   - `v1/customers.validation.ts` -> services/customers
 *   - `v1/operations.validation.ts` -> services/enrichment + services/reconciliation
 *
 * This file is intentionally kept as a pure re-export so that routes and
 * services can continue to import every schema and inferred input type from
 * `../validation/v1.validation` without churn. Do not add new logic here;
 * add it to the appropriate `v1/*.validation.ts` module instead.
 */

export {
  objectIdSchema,
  sourceCompanySchema,
  localSchema,
  leadModelSchema,
  moveSizeSchema,
} from "./v1/common";

export {
  createFormLeadSchema,
  updateFormLeadSchema,
  searchFormLeadsSchema,
  granotDeliveryIssuesQuerySchema,
  resolveGranotFormLeadSchema,
  granotFormLeadSyncSchema,
  browseFormLeadsQuerySchema,
  browseCallLeadsQuerySchema,
  createCallLeadSchema,
  updateCallLeadSchema,
  searchCallLeadsSchema,
  type CreateFormLeadInput,
  type UpdateFormLeadInput,
  type BrowseFormLeadsQuery,
  type BrowseCallLeadsQuery,
  type CreateCallLeadInput,
  type UpdateCallLeadInput,
  type SearchCallLeadsInput,
} from "./v1/leads.validation";

export {
  createBookedLeadSchema,
  createBookedLeadFromSourceSchema,
  createReferralBookingSchema,
  createLeadlessBookingSchema,
  OWNER_ONLY_BOOKING_UPDATE_FIELDS,
  updateBookedLeadSchema,
  type CreateBookedLeadInput,
  type CreateAutoBookingInput,
  type CreateBookedLeadFromSourceInput,
  type CreateReferralBookingInput,
  type CreateLeadlessBookingInput,
  type UpdateBookedLeadInput,
} from "./v1/bookings.validation";

export {
  bookingLeadCandidateSearchSchema,
  bookingLeadReconciliationListQuerySchema,
  createEmployeeBookingSubmissionSchema,
  createReconciliationFormLeadSchema,
  refreshBookingLeadCandidatesSchema,
  reopenBookingLeadReconciliationSchema,
  resolveBookingLeadReconciliationSchema,
  updatePendingEmployeeBookingSchema,
  type BookingLeadCandidateSearchInput,
  type BookingLeadReconciliationListQuery,
  type CreateEmployeeBookingSubmissionInput,
  type CreateReconciliationFormLeadInput,
  type RefreshBookingLeadCandidatesInput,
  type ReopenBookingLeadReconciliationInput,
  type ResolveBookingLeadReconciliationInput,
  type UpdatePendingEmployeeBookingInput,
} from "./v1/employeeBookings.validation";

export {
  createCancelledLeadSchema,
  updateCancelledLeadSchema,
  type CreateCancelledLeadInput,
  type UpdateCancelledLeadInput,
} from "./v1/cancellations.validation";

export {
  createCustomerSchema,
  updateCustomerSchema,
  type CreateCustomerInput,
  type UpdateCustomerInput,
} from "./v1/customers.validation";

export {
  callLeadEnrichmentBatchSchema,
  bookedCallLeadReconciliationBatchSchema,
  type CallLeadEnrichmentBatchInput,
  type CallLeadEnrichmentRowInput,
  type BookedCallLeadReconciliationBatchInput,
  type BookedCallLeadReconciliationRowInput,
} from "./v1/operations.validation";

export {
  adminBrowseQuerySchema,
  catalogCreateSchema,
  catalogListQuerySchema,
  catalogUpdateSchema,
  catalogActivationSchema,
  leadSourceCompanyCreateSchema,
  leadSourceCompanyUpdateSchema,
  sourceGranularityListQuerySchema,
  sourceGranularityCreateSchema,
  sourceGranularityUpdateSchema,
  sourceActivationSchema,
  sourceResolutionPreviewSchema,
  granotCrmSourceRegistryUpdateSchema,
  granotCrmSourceLifecycleActivationSchema,
  granotCrmSourceOutboundSmsSchema,
  granotCrmSourceOutboundSmsRecentQuerySchema,
  ownerGranotNameCreateSchema,
  adminDatabaseScopeSchema,
  adminScopeOnlyQuerySchema,
  adminSearchQuerySchema,
  type AdminBrowseQuery,
  type AdminSearchQuery,
  type CatalogCreateInput,
  type CatalogUpdateInput,
  type LeadSourceCompanyCreateInput,
  type LeadSourceCompanyUpdateInput,
} from "./v1/admin.validation";

export {
  sourceLabelMappingCreateSchema,
  sourceLabelMappingActivationSchema,
  sourceLabelMappingListQuerySchema,
  sourceLabelResolutionPreviewSchema,
} from "./v1/sourceLabelMappings.validation";

export {
  leadSourceSetupCommandSchema,
  leadSourceListQuerySchema,
  leadSourceDetailQuerySchema,
} from "./v1/leadSourceSetup.validation";

export {
  analyticsQuerySchema,
  analyticsReportSchema,
  overviewQuerySchema,
  type AnalyticsQuery,
  type AnalyticsReport,
} from "./v1/analytics.validation";

export {
  sheetSyncJobsQuerySchema,
  sheetSyncRecordStatusQuerySchema,
  sheetSyncJobStatusQuerySchema,
  deleteSheetReceiptQuerySchema,
  sheetSyncQueueQuerySchema,
  sheetSyncRunsQuerySchema,
  sheetSyncRetrySchema,
  sheetContainsSchema,
  type SheetSyncJobsQuery,
  type SheetSyncRecordStatusQuery,
  type SheetSyncJobStatusQuery,
  type SheetSyncQueueQuery,
  type SheetSyncRunsQuery,
  type SheetSyncRetryInput,
} from "./v1/sheetSync.validation";

export {
  adminTestimonialsQuerySchema,
  listTestimonialsQuerySchema,
  type AdminTestimonialsQuery,
  type ListTestimonialsQuery,
} from "./v1/testimonials.validation";

export {
  listMovingCarriersQuerySchema,
  movingCarrierCreateSchema,
  movingCarrierImportSchema,
  movingCarrierUpdateSchema,
  type ListMovingCarriersQuery,
  type MovingCarrierCreateInput,
  type MovingCarrierImportInput,
  type MovingCarrierUpdateInput,
} from "./v1/movingCarriers.validation";


export {
  leadMessagesQuerySchema,
  leadMessageRetrySchema,
  type LeadMessagesQuery,
} from "./v1/leadMessaging.validation";

export {
  registryChangesQuerySchema,
  registryOverviewQuerySchema,
  registryHealthQuerySchema,
  cplSnapshotQuerySchema,
  simpleCplScheduleSchema,
  advancedCplScheduleCommandSchema,
  cplCorrectionPreviewSchema,
  createCplCorrectionSchema,
  cancelCplCorrectionSchema,
  ringCentralRouteListQuerySchema,
  ringCentralRouteCreateSchema,
  ringCentralRouteUpdateSchema,
  ringCentralRouteReasonSchema,
  ringCentralRouteAssignmentSchema,
} from "./v1/operationsRegistry.validation";

export {
  granotLifecycleActivationCommandSchema,
  granotLifecycleRequeueCommandSchema,
} from "./v1/granotLifecycle.validation";

export {
  createTariffAdjustmentsSchema,
  formatTariffEffectiveDate,
  type CreateTariffAdjustmentsInput,
} from "./v1/tariffAdjustments.validation";

export {
  createExtensionUserSchema,
} from "./v1/extensionUsers.validation";
export * from "./v1/salesIntelligence";
