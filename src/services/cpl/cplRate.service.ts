import {
  CPL_RATE_DEFINITIONS,
  type CplLeadType,
  type CplRateDefinition,
} from "../../config/domain/cplRateDefinitions";
import type { LocalType } from "../../config/domain/constants";
import { CplRate, type CplRateDocument } from "../../models/CplRate";
import {
  listLeadSourceCompanies,
  type LeadSourceGranularityItem,
} from "../leadSourceCompanies";
import { recordCompatibilityRead } from "../operationsRegistry";

export type CplRateItem = {
  id: string;
  label: string;
  source_company: string;
  lead_source_company?: string;
  source_granularity_key?: string;
  lead_type: CplLeadType;
  local?: LocalType;
  cpl: number;
  createdAt?: Date;
  updatedAt?: Date;
};

export async function listCplRates(): Promise<CplRateItem[]> {
  recordCompatibilityRead("legacy_cpl_rates", "admin_list");
  const sourceCompanies = await listLeadSourceCompanies({ includeInactive: true });
  const catalogRates = sourceCompanies.flatMap((company) =>
    company.granularities.map((granularity) =>
      toCatalogCplRateItem(company, granularity),
    ),
  );
  if (catalogRates.length) {
    return catalogRates;
  }

  await ensureCplRatesSeeded();
  const docs = await CplRate.find().lean().exec();
  const byLabel = new Map(docs.map((doc) => [doc.label, doc]));
  return CPL_RATE_DEFINITIONS.map((definition) => {
    const doc = byLabel.get(definition.label);
    return toCplRateItem(definition, doc);
  });
}

async function ensureCplRatesSeeded(): Promise<void> {
  const existing = await CplRate.find({}, { label: 1 }).lean().exec();
  const existingLabels = new Set(existing.map((doc) => doc.label));
  const missing = CPL_RATE_DEFINITIONS.filter((definition) => !existingLabels.has(definition.label));
  if (!missing.length) {
    return;
  }

  await Promise.all(
    missing.map((definition) =>
      CplRate.updateOne(
        { label: definition.label },
        {
          $setOnInsert: {
            label: definition.label,
            source_company: definition.sourceCompany,
            lead_type: definition.leadType,
            ...(definition.local ? { local: definition.local } : {}),
            cpl: definition.defaultCpl,
          },
        },
        { upsert: true },
      ).exec(),
    ),
  );
}

function toCplRateItem(
  definition: CplRateDefinition,
  doc: Pick<CplRateDocument, "cpl" | "createdAt" | "updatedAt"> & { _id?: unknown } | undefined,
): CplRateItem {
  return {
    id: definition.label,
    label: definition.label,
    source_company: definition.sourceCompany,
    lead_type: definition.leadType,
    ...(definition.local ? { local: definition.local } : {}),
    cpl: doc?.cpl ?? definition.defaultCpl,
    ...(doc?.createdAt ? { createdAt: doc.createdAt } : {}),
    ...(doc?.updatedAt ? { updatedAt: doc.updatedAt } : {}),
  };
}

function toCatalogCplRateItem(
  company: { id: string; company_slug: string },
  granularity: LeadSourceGranularityItem,
): CplRateItem {
  return {
    id: granularity.crm_label,
    label: granularity.crm_label,
    source_company: company.company_slug,
    lead_source_company: company.id,
    source_granularity_key: granularity.granularity_key,
    lead_type: granularity.channel,
    ...(granularity.local ? { local: granularity.local } : {}),
    cpl: granularity.cpl,
  };
}
