/**
 * Insights entry points (doc 09). Read-only; every lead is priced with the live lead cost (`pricing.ts`).
 * Routes: `GET /api/v1/admin/insights/{analytics,allocation-cost}`,
 * `GET /api/v1/admin/daily-operations/lead-spend`, `GET /api/v1/admin/money/spend`.
 */
import { z } from "zod";
import { easternHour } from "../dailyOperations/dayDocument";
import { buildAnalyticsReport, comparisonCoverage } from "./analyticsReport";
import { loadInsightsCatalog } from "./catalog";
import { filterFacts, loadLeadFacts, loadPeriodFacts, loadRecentLeadFacts } from "./facts";
import {
  buildAllocationReport,
  buildLeadSpendDay,
  buildMoneySpend,
  moneyRangeDays,
  type MoneySpendResponse,
} from "./otherReports";
import { resolvePeriods } from "./period";
import {
  INSIGHTS_COMPARE_MODES,
  INSIGHTS_PERIOD_PRESETS,
  type InsightsAllocationReport,
  type InsightsAnalyticsReport,
  type InsightsComparison,
  type InsightsLeadSpendDay,
} from "./types";

export * from "./types";
export { InsightsPeriodError } from "./period";
export type { MoneySpendResponse } from "./otherReports";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const insightsQuerySchema = z
  .object({
    period: z.enum(INSIGHTS_PERIOD_PRESETS).default("last_30"),
    compare: z.enum(INSIGHTS_COMPARE_MODES).default("previous"),
    from: day.optional(),
    to: day.optional(),
    sources: z
      .string()
      .optional()
      .transform((value) =>
        (value ?? "")
          .split(",")
          .map((slug) => slug.trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 50),
      ),
  })
  .strip();
export type InsightsQueryInput = z.infer<typeof insightsQuerySchema>;

export const moneySpendQuerySchema = z.object({ range: z.enum(["today", "yesterday", "this_week", "this_month"]).default("today") }).strip();

async function periodsWithCoverage(query: InsightsQueryInput, now: Date) {
  const resolved = resolvePeriods({ preset: query.period, from: query.from, to: query.to, compare: query.compare }, now);
  const catalog = await loadInsightsCatalog();
  const comparison: InsightsComparison | null = resolved.comparison
    ? { ...resolved.comparison, coverage: comparisonCoverage(resolved.comparison, catalog.first_lead_day) }
    : null;
  return { ...resolved, comparison, catalog };
}

export async function getInsightsAnalytics(query: InsightsQueryInput, now: Date = new Date()): Promise<InsightsAnalyticsReport> {
  const { today, period, comparison, catalog } = await periodsWithCoverage(query, now);
  const [current, previous] = await Promise.all([
    loadPeriodFacts(catalog, period),
    comparison && comparison.coverage !== "none" ? loadPeriodFacts(catalog, comparison) : Promise.resolve(null),
  ]);
  return buildAnalyticsReport({
    catalog,
    today,
    period,
    comparison,
    sources: query.sources,
    now: filterFacts(current, query.sources),
    then: previous ? filterFacts(previous, query.sources) : null,
    generatedAt: now,
  });
}

export async function getInsightsAllocation(query: InsightsQueryInput, now: Date = new Date()): Promise<InsightsAllocationReport> {
  const { today, period, comparison, catalog } = await periodsWithCoverage(query, now);
  const [current, previousLeads] = await Promise.all([
    loadPeriodFacts(catalog, period),
    comparison && comparison.coverage !== "none" ? loadLeadFacts(catalog, comparison) : Promise.resolve(null),
  ]);
  return buildAllocationReport({
    catalog,
    today,
    period,
    comparison,
    leads: current.leads,
    comparisonLeads: previousLeads,
    cohort: current.cohortBookings,
    generatedAt: now,
  });
}

export async function getDailyLeadSpend(now: Date = new Date()): Promise<InsightsLeadSpendDay> {
  const { today } = resolvePeriods({ preset: "today", compare: "none" }, now);
  const catalog = await loadInsightsCatalog();
  const leads = await loadRecentLeadFacts(catalog, today);
  return buildLeadSpendDay({ catalog, today, nowHour: easternHour(now), leads, now });
}

export async function getMoneySpend(range: z.infer<typeof moneySpendQuerySchema>["range"], now: Date = new Date()): Promise<MoneySpendResponse> {
  const { today } = resolvePeriods({ preset: "today", compare: "none" }, now);
  const catalog = await loadInsightsCatalog();
  const facts = await loadPeriodFacts(catalog, moneyRangeDays(range, today));
  return buildMoneySpend({ catalog, today, range, leads: facts.leads, cohort: facts.cohortBookings, now });
}
