import { createHash } from "node:crypto";
import { z } from "zod";
import { insightsCollection } from "./catalog";
import { InsightsPeriodError } from "./period";
import { getWorkspaceWindow, workspaceQuery } from "./workspace";
import { websiteMetrics } from "./websites";

type WindowData = Awaited<ReturnType<typeof getWorkspaceWindow>>;
type WebsiteData = {
  range: WindowData["current"]["range"];
  rows: { site: string; visits: number | null; forms: number | null }[];
};
const checksum = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const reportId = z.string().regex(/^[a-f0-9]{64}$/);
export const reportInput = workspaceQuery.extend({ observed: z.string().datetime(), revision: reportId });

function numbers(period: WindowData["current"]) {
  const { range, totals, texts, coverage } = period;
  return { range, totals, texts, coverage, series: period.series.map((r) => r.leads) };
}

export function reportNumbers(data: WindowData) {
  return {
    version: 1,
    unit: data.unit,
    observed: data.observed,
    current: numbers(data.current),
    prior: numbers(data.prior),
    reps: data.current.reps.slice(0, 6).map((r) => ({ name: r.name.slice(0, 50), bookings: r.bookings, binder: r.binder })),
    sources: data.current.sources
      .slice(0, 6)
      .map((r) => ({ name: r.name.slice(0, 50), leads: r.leads, converted: r.converted, spend: r.spend })),
  };
}
export const revisionFor = (data: WindowData) => checksum(reportNumbers(data));

export function freeze(data: WindowData, web: WebsiteData) {
  if (data.current.range.cutoff !== web.range.cutoff || data.current.range.start !== web.range.start)
    throw new InsightsPeriodError("Website period changed.");
  const sites = web.rows.slice(0, 6).map(({ site, visits, forms }) => ({ site, visits, forms }));
  return structuredClone({ ...reportNumbers(data), sites });
}
const reports = () =>
  insightsCollection("insight_reports") as unknown as import("mongodb").Collection<
    { _id: string; report_id: string } & ReturnType<typeof freeze>
  >;
export async function loadReport(id: string) {
  const found = await reports().findOne({ _id: id }, { projection: { _id: 0 } });
  if (!found) throw new InsightsPeriodError("Report unavailable.");
  return found;
}

export async function createReport({ unit, date, observed, revision }: z.infer<typeof reportInput>) {
  const when = new Date(observed);
  if (+when > Date.now() || Date.now() - +when > 3600000)
    throw new InsightsPeriodError("Refresh the period before creating a report.");
  const data = await getWorkspaceWindow({ unit, date }, when);
  if (revisionFor(data) !== revision)
    throw new InsightsPeriodError("These numbers changed. Refresh and review the period before creating a report.");
  const snapshot = freeze(data, await websiteMetrics({ unit, date }, when));
  const doc = { report_id: revision, ...snapshot };
  // Deterministic Mongo key serializes concurrent retries. Never overwrite a frozen report.
  const _id = revision;
  await reports().updateOne({ _id }, { $setOnInsert: doc }, { upsert: true });
  return loadReport(revision);
}
