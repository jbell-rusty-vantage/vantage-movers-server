import type { AnalyticsQuery, AnalyticsReport } from "../../validation/v1.validation";
import { getAdminModels } from "../admin/adminScope.service";
import { getSummary } from "./summary.service";
import { getWebsiteOutcomes } from "./websiteOutcomes.service";

// Only `summary` and `website-outcomes` remain (December 18, 2026): the daily Owner report in vantage-critical-alerts
// reads it. The other analytics reports and their CSV export were retired with the Admin
// Insights workspace; the Owner uses his own dashboard and the MCP server's Insights read.

export type AnalyticsPayload = Record<string, unknown>;

export type AnalyticsResponse = {
  report: AnalyticsReport;
  generated_at: string;
  data: AnalyticsPayload;
};

export async function getAnalyticsReport(
  report: AnalyticsReport,
  query: AnalyticsQuery,
): Promise<AnalyticsResponse> {
  return {
    report,
    generated_at: new Date().toISOString(),
    data: report === "website-outcomes"
      ? await getWebsiteOutcomes(getAdminModels(), query)
      : await getSummary(getAdminModels(), query),
  };
}
