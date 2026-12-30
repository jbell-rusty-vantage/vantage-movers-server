/**
 * Lead sources: companies, feeds, Granot source names, label mappings and resolution previews.
 * Mounted by `v1.routes.ts` behind `requireApiSecret`.
 */
import { Router, type Request, type Response } from "express";
import { connectMongo } from "../db";
import {
  requireRegistryReadActor,
  requireRegistryOwnerActor,
  createOrUpdateSourceCompany,
  createOrUpdateSourceGranularity,
  createOrUpdateGranotCrmSource,
  createGranotNameFromOwnerIntent,
  listRecentGranotCrmSourceSms,
  setGranotCrmSourceOutboundSms,
  getProjectedGranotCrmSource,
  getSourceCompany,
  getSourceCompanyBySlug,
  getSourceGranularity,
  listProjectedGranotCrmSources,
  listSourceCompanies,
  listSourceGranularities,
  setGranotCrmSourceLifecycleEnabled,
  listCplSchedule,
  mutateAdvancedCplSchedule,
  previewSourceDependency,
  previewSourceResolution,
  previewLabelResolution,
  createLabelMapping,
  listLabelMappings,
  setLabelMappingActivation,
  setSourceCompanyActivation,
  setSourceGranularityActivation,
  type SourceCompanyCommand,
  type AdvancedCplOperation,
} from "../services/operationsRegistry";
import {
  catalogListQuerySchema,
  leadSourceCompanyCreateSchema,
  leadSourceCompanyUpdateSchema,
  sourceGranularityListQuerySchema,
  sourceGranularityCreateSchema,
  sourceGranularityUpdateSchema,
  sourceActivationSchema,
  sourceResolutionPreviewSchema,
  sourceLabelMappingCreateSchema,
  sourceLabelMappingActivationSchema,
  sourceLabelMappingListQuerySchema,
  sourceLabelResolutionPreviewSchema,
  granotCrmSourceRegistryUpdateSchema,
  granotCrmSourceLifecycleActivationSchema,
  granotCrmSourceOutboundSmsSchema,
  granotCrmSourceOutboundSmsRecentQuerySchema,
  ownerGranotNameCreateSchema,
  advancedCplScheduleCommandSchema,
  type LeadSourceCompanyCreateInput,
  type LeadSourceCompanyUpdateInput,
} from "../validation/v1.validation";
import { getValidObjectId, getVantageAuth, sendError } from "./v1RouteHelpers";

const router = Router();

router.get("/api/v1/admin/source-companies", handleLeadSourceCompaniesList);
router.get("/api/v1/admin/source-companies/:id", handleLeadSourceCompanyDetail);
router.post("/api/v1/admin/source-companies", handleLeadSourceCompanyCreate);
router.patch(
  "/api/v1/admin/source-companies/:id",
  handleLeadSourceCompanyUpdate,
);
router.post(
  "/api/v1/admin/source-companies/:id/activation",
  handleSourceCompanyActivation,
);
router.get(
  "/api/v1/admin/source-companies/:id/dependencies",
  handleSourceCompanyDependencies,
);
router.get("/api/v1/admin/source-granularities", handleSourceGranularitiesList);
router.get(
  "/api/v1/admin/source-granularities/:id",
  handleSourceGranularityDetail,
);
router.post(
  "/api/v1/admin/source-granularities",
  handleSourceGranularityCreate,
);
router.patch(
  "/api/v1/admin/source-granularities/:id",
  handleSourceGranularityUpdate,
);
router.post(
  "/api/v1/admin/source-granularities/:id/activation",
  handleSourceGranularityActivation,
);
router.get(
  "/api/v1/admin/source-granularities/:id/dependencies",
  handleSourceGranularityDependencies,
);
router.get("/api/v1/admin/granot-crm-sources", handleGranotCrmSourcesList);
router.post("/api/v1/admin/granot-crm-sources", handleGranotCrmSourceCreate);
router.get("/api/v1/admin/granot-crm-sources/:id", handleGranotCrmSourceDetail);
router.patch(
  "/api/v1/admin/granot-crm-sources/:id",
  handleGranotCrmSourceUpdate,
);
router.patch(
  "/api/v1/admin/granot-crm-sources/:id/activation",
  handleGranotCrmSourceActivation,
);
router.patch(
  "/api/v1/admin/granot-crm-sources/:id/outbound-sms",
  handleGranotCrmSourceOutboundSms,
);
router.get(
  "/api/v1/admin/granot-crm-sources/:id/outbound-sms/recent",
  handleGranotCrmSourceOutboundSmsRecent,
);
router.post(
  "/api/v1/admin/source-resolution/preview",
  handleSourceResolutionPreview,
);
router.post(
  "/api/v1/admin/source-label-mappings",
  handleSourceLabelMappingCreate,
);
router.patch(
  "/api/v1/admin/source-label-mappings/:id/activation",
  handleSourceLabelMappingActivation,
);
router.get(
  "/api/v1/admin/source-label-mappings",
  handleSourceLabelMappingsList,
);
router.post(
  "/api/v1/admin/source-label-resolution/preview",
  handleSourceLabelResolutionPreview,
);
router.get(
  "/api/v1/admin/source-granularities/:id/cpl-periods",
  handleCplPeriods,
);
router.post(
  "/api/v1/admin/source-granularities/:id/cpl-schedule/commands",
  handleAdvancedCplScheduleCommand,
);

async function handleLeadSourceCompaniesList(req: Request, res: Response) {
  try {
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = catalogListQuerySchema.parse(req.query);
    const items = await listSourceCompanies({
      includeInactive: parsed.include_inactive === true,
    });
    return res.json({ ok: true, data: { items } });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleLeadSourceCompanyDetail(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await getSourceCompany(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleLeadSourceCompanyCreate(req: Request, res: Response) {
  try {
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = leadSourceCompanyCreateSchema.parse(req.body);
    await createOrUpdateSourceCompany(toSourceCompanyCommand(parsed), actor);
    const data = await getSourceCompanyBySlug(parsed.company_slug);
    return res.status(201).json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleLeadSourceCompanyUpdate(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = leadSourceCompanyUpdateSchema.parse(req.body);
    await createOrUpdateSourceCompany(
      toSourceCompanyCommand(parsed, id),
      actor,
    );
    const data = await getSourceCompany(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceCompanyActivation(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = sourceActivationSchema.parse(req.body);
    await setSourceCompanyActivation(
      {
        id,
        active: parsed.active,
        reason: parsed.reason,
        replacement_default_id: parsed.replacement_default_id,
        remove_automatic_use_for_channel:
          parsed.remove_automatic_use_for_channel,
      },
      actor,
    );
    const data = await getSourceCompany(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceCompanyDependencies(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await previewSourceDependency({
      entity_type: "source_company",
      entity_id: id,
    });
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceGranularitiesList(req: Request, res: Response) {
  try {
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = sourceGranularityListQuerySchema.parse(req.query);
    const items = await listSourceGranularities({
      includeInactive: parsed.include_inactive === true,
      ...(parsed.source_company
        ? { sourceCompanyId: parsed.source_company }
        : {}),
      ...(parsed.channel ? { channel: parsed.channel } : {}),
    });
    return res.json({ ok: true, data: { items } });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceGranularityDetail(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await getSourceGranularity(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceGranularityCreate(req: Request, res: Response) {
  try {
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = sourceGranularityCreateSchema.parse(req.body);
    const data = await createOrUpdateSourceGranularity(
      {
        source_company: parsed.source_company,
        granularity_key: parsed.granularity_key,
        channel: parsed.channel,
        owner_label: parsed.owner_label,
        crm_label: parsed.crm_label,
        ...(parsed.aliases !== undefined ? { aliases: parsed.aliases } : {}),
        ...(parsed.local !== undefined ? { local: parsed.local } : {}),
        ...(parsed.source_sites !== undefined
          ? { source_sites: parsed.source_sites }
          : {}),
        ...(parsed.priority !== undefined ? { priority: parsed.priority } : {}),
        ...(parsed.sheet_tab_name !== undefined
          ? { sheet_tab_name: parsed.sheet_tab_name }
          : {}),
        ...(parsed.created_from ? { created_from: parsed.created_from } : {}),
        ...(parsed.reason ? { reason: parsed.reason } : {}),
      },
      actor,
    );
    return res.status(201).json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceGranularityUpdate(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = sourceGranularityUpdateSchema.parse(req.body);
    const data = await createOrUpdateSourceGranularity(
      { id, ...parsed },
      actor,
    );
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceGranularityActivation(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = sourceActivationSchema.parse(req.body);
    const data = await setSourceGranularityActivation(
      {
        id,
        active: parsed.active,
        reason: parsed.reason,
        replacement_default_id: parsed.replacement_default_id,
        remove_automatic_use_for_channel:
          parsed.remove_automatic_use_for_channel,
      },
      actor,
    );
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceGranularityDependencies(
  req: Request,
  res: Response,
) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await previewSourceDependency({
      entity_type: "source_granularity",
      entity_id: id,
    });
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleGranotCrmSourceCreate(req: Request, res: Response) {
  try {
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = ownerGranotNameCreateSchema.parse(req.body);
    const data = await createGranotNameFromOwnerIntent(parsed, actor);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleGranotCrmSourcesList(req: Request, res: Response) {
  try {
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const items = await listProjectedGranotCrmSources();
    return res.json({ ok: true, data: { items } });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleGranotCrmSourceDetail(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await getProjectedGranotCrmSource(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleGranotCrmSourceUpdate(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = granotCrmSourceRegistryUpdateSchema.parse(req.body);
    const mutation = await createOrUpdateGranotCrmSource(
      {
        id,
        granot_label: parsed.granot_label,
        ...(parsed.default_channel
          ? { default_channel: parsed.default_channel }
          : {}),
        ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
        ...(parsed.notes !== undefined ? { notes: parsed.notes } : {}),
        lifecycle_enabled: parsed.lifecycle_enabled,
        lifecycle_disposition: parsed.lifecycle_disposition,
        lead_created_policy: parsed.lead_created_policy,
        lead_source_company: parsed.lead_source_company ?? null,
        lifecycle_routes: parsed.lifecycle_routes,
        ...(parsed.lifecycle_policy_version !== undefined
          ? { lifecycle_policy_version: parsed.lifecycle_policy_version }
          : {}),
        reason: parsed.reason,
      },
      actor,
    );
    const data = await getProjectedGranotCrmSource(id);
    return res.json({
      ok: true,
      data: {
        ...data,
        ...(mutation.customer_text_turned_off_due_to_policy_change
          ? {
              customer_text_turned_off_due_to_policy_change: true,
              customer_text_review_sentence:
                "Customer text will be turned off because this Granot name will no longer create Leads.",
            }
          : {}),
      },
    });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleGranotCrmSourceOutboundSms(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = granotCrmSourceOutboundSmsSchema.parse(req.body);
    const data = await setGranotCrmSourceOutboundSms(
      {
        granot_crm_source_id: id,
        enabled: parsed.enabled,
        body_template: parsed.body_template,
        consent_basis: parsed.consent_basis,
        reason: parsed.reason,
      },
      actor,
    );
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleGranotCrmSourceOutboundSmsRecent(
  req: Request,
  res: Response,
) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = granotCrmSourceOutboundSmsRecentQuerySchema.parse(req.query);
    const items = await listRecentGranotCrmSourceSms({
      granot_crm_source_id: id,
      limit: parsed.limit,
    });
    return res.json({ ok: true, data: { items } });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleGranotCrmSourceActivation(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = granotCrmSourceLifecycleActivationSchema.parse(req.body);
    await setGranotCrmSourceLifecycleEnabled(
      {
        id,
        lifecycle_enabled: parsed.lifecycle_enabled,
        reason: parsed.reason,
      },
      actor,
    );
    const data = await getProjectedGranotCrmSource(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceResolutionPreview(req: Request, res: Response) {
  try {
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = sourceResolutionPreviewSchema.parse(req.body);
    const data = await previewSourceResolution(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceLabelMappingCreate(req: Request, res: Response) {
  try {
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = sourceLabelMappingCreateSchema.parse(req.body);
    const data = await createLabelMapping(parsed, actor);
    return res.status(201).json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceLabelMappingActivation(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = sourceLabelMappingActivationSchema.parse(req.body);
    const data = await setLabelMappingActivation(
      id,
      parsed.active,
      parsed.reason,
      actor,
    );
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceLabelMappingsList(req: Request, res: Response) {
  try {
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = sourceLabelMappingListQuerySchema.parse(req.query);
    const data = await listLabelMappings(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleSourceLabelResolutionPreview(req: Request, res: Response) {
  try {
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const parsed = sourceLabelResolutionPreviewSchema.parse(req.body);
    const data = await previewLabelResolution(parsed);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleCplPeriods(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    requireRegistryReadActor(req, getVantageAuth(req));
    const data = await listCplSchedule(id);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

async function handleAdvancedCplScheduleCommand(req: Request, res: Response) {
  try {
    const id = getValidObjectId(req);
    await connectMongo();
    const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
    const parsed = advancedCplScheduleCommandSchema.parse(req.body);
    let operation: AdvancedCplOperation;
    switch (parsed.operation) {
      case "add_future":
        operation = {
          type: "add_future",
          effective_date: parsed.effective_date,
          amount: parsed.amount,
        };
        break;
      case "split":
        operation = {
          type: "split",
          period_id: parsed.period_id,
          effective_date: parsed.effective_date,
          amount: parsed.amount,
        };
        break;
      case "correct_period":
        operation = {
          type: "correct_period",
          period_id: parsed.period_id,
          amount: parsed.amount,
        };
        break;
      case "replace_schedule":
        operation = {
          type: "replace_schedule",
          periods: parsed.periods.map((period) => ({
            amount: period.amount,
            start_date: period.effective_from_date,
            end_date: period.effective_until_date,
          })),
        };
        break;
    }
    const data = await mutateAdvancedCplSchedule(
      {
        source_granularity_id: id,
        expected_revision: parsed.expected_revision,
        operation,
        reason: parsed.reason,
      },
      actor,
    );
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(req, res, error);
  }
}

function toSourceCompanyCommand(
  parsed: LeadSourceCompanyCreateInput | LeadSourceCompanyUpdateInput,
  id?: string,
): SourceCompanyCommand {
  return {
    ...(id ? { id } : {}),
    ...("company_slug" in parsed && parsed.company_slug
      ? { company_slug: parsed.company_slug }
      : {}),
    ...(parsed.name !== undefined ? { name: parsed.name } : {}),
    ...(parsed.owner_label !== undefined
      ? { owner_label: parsed.owner_label }
      : {}),
    ...(parsed.aliases !== undefined ? { aliases: parsed.aliases } : {}),
    ...(parsed.default_form_granularity !== undefined
      ? { default_form_granularity: parsed.default_form_granularity ?? null }
      : {}),
    ...(parsed.default_call_granularity !== undefined
      ? { default_call_granularity: parsed.default_call_granularity ?? null }
      : {}),
    ...(parsed.sheet_config?.spreadsheet_id !== undefined
      ? { spreadsheet_id: parsed.sheet_config.spreadsheet_id ?? null }
      : {}),
    ...(parsed.sheet_config?.has_bad_tabs !== undefined
      ? { has_bad_tabs: parsed.sheet_config.has_bad_tabs }
      : {}),
    ...(parsed.sheet_config?.projection_mode
      ? { projection_mode: parsed.sheet_config.projection_mode }
      : {}),
    ...(parsed.created_from ? { created_from: parsed.created_from } : {}),
    ...(parsed.reason ? { reason: parsed.reason } : {}),
  };
}

export default router;
