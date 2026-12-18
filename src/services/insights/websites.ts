import { loadInsightsCatalog } from "./catalog";
import { loadLeadFacts, type LeadFact } from "./facts";
import { resolveWindow, type WindowRange } from "./workspace";

const properties = [
  { site: "vantagehomemovers.com", path: "/", main: true },
  { site: "vantagequotes.com", path: "/", main: false },
  { site: "vantagequotes.com/tbm", path: "/tbm", main: false },
  { site: "vantagequotes.com/tbm-primes", path: "/tbm-primes", main: false },
  { site: "vantagemoves.com/top10", path: "/top10", main: false },
  { site: "vantagequotes.com/getmovers", path: "/getmovers", main: false },
];
type Property = (typeof properties)[number];
export async function traffic(property: Property, range: WindowRange) {
  const token = process.env.WEB_ANALYTICS_TOKEN;
  const projectId = property.main ? process.env.WEB_ANALYTICS_MAIN_PROJECT_ID : process.env.WEB_ANALYTICS_PARTNERS_PROJECT_ID;
  if (!token || !projectId) return null;
  const query = new URLSearchParams({
    projectId,
    slug: "vantage-4d3db9ef",
    since: range.since,
    until: new Date(Date.parse(range.cutoff) - 1).toISOString(),
    by: "environment",
  });
  if (!property.main) query.set("filter", "requestPath eq '" + property.path + "'");
  const res = await fetch("https://api.vercel.com/v1/query/web-analytics/visits/aggregate?" + query, {
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(4500),
    redirect: "error",
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    query?: { since?: string; until?: string };
    data?: { visitors: number; pageviews: number; environment: string }[];
  };
  if (
    !data.query?.since ||
    !data.query.until ||
    Date.parse(data.query.since) !== Date.parse(range.since) ||
    Date.parse(data.query.until) !== Date.parse(range.cutoff) - 1
  )
    return null;
  const prod = data.data?.find((row) => row.environment === "production");
  return prod && Number.isSafeInteger(prod.visitors) && Number.isSafeInteger(prod.pageviews)
    ? { visits: prod.visitors, pageviews: prod.pageviews }
    : null;
}

export async function siteRows(range: WindowRange, leads: LeadFact[] | null, read = traffic) {
  return Promise.all(
    properties.map(async (property) => {
      const project = property.main ? "vantage-movers-clients-main-site" : "vantage-movers-clients";
      const forms =
        leads?.filter(
          (l) =>
            l.kind === "form" &&
            l.site
              ?.toLowerCase()
              .replace(/^https?:\/\/(www\.)?/, "")
              .replace(/\/$/, "") === property.site &&
            (!l.arrivedAt || l.arrivedAt < new Date(range.cutoff)),
        ).length ?? null;
      const counts = await read(property, range).catch(() => null);
      return {
        site: property.site,
        forms,
        visits: counts?.visits ?? null,
        pageviews: counts?.pageviews ?? null,
        speed_url: "https://vercel.com/vantage-4d3db9ef/" + project + "/speed-insights",
      };
    }),
  );
}

// The same read-only metrics query used by Vercel CLI. Discover the project schema before
// requesting a percentile. A partner needs a path dimension to avoid reporting project-wide speed.
export async function speedByProperty(main: boolean, range: WindowRange, request = fetch) {
  const values = new Map<string, number>();
  const ownerId = process.env.WEB_ANALYTICS_TEAM_ID;
  const token = process.env.WEB_ANALYTICS_TOKEN;
  const project = main ? process.env.WEB_ANALYTICS_MAIN_PROJECT_ID : process.env.WEB_ANALYTICS_PARTNERS_PROJECT_ID;
  if (!ownerId || !token || !project) return values;
  const metric = "vercel.speed_insights.lcp_ms";
  const api = "https://api.vercel.com/metrics/v1";
  const opts = {
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    redirect: "error" as const,
    signal: AbortSignal.timeout(5000),
  };
  const params = new URLSearchParams({ teamId: ownerId, kind: "system", projectId: project, search: metric, limit: "10" });
  const res = await request(api + "?" + params, opts);
  if (!res.ok) return values;
  type Metric = { id: string; dimensions: string[]; aggregations: string[] };
  const schema = (await res.json()) as { metrics: Metric[] };
  const item = schema.metrics.find((m) => m.id === metric);
  if (!item?.aggregations.includes("p75") || !item.dimensions.includes("environment")) return values;
  const path = ["requestPath", "path"].find((key) => item.dimensions.includes(key));
  if (!main && !path) return values;
  const metrics: Record<string, unknown> = {};
  const selected = properties.filter((p) => p.main === main);
  for (const [i, p] of selected.entries()) {
    metrics["lcp" + i] = {
      metric,
      aggregation: "p75",
      filter: 'environment == "production"' + (main ? "" : " and " + path + ' == "' + p.path + '"'),
    };
  }
  const data = await request(api + "?teamId=" + encodeURIComponent(ownerId), {
    ...opts,
    method: "POST",
    body: JSON.stringify({
      scope: { ownerId, projectIds: [project] },
      timeRange: { start: range.since, end: range.cutoff },
      metrics,
      outputs: Object.keys(metrics),
    }),
  });
  if (!data.ok) return values;
  const result = (await data.json()) as { summary: { values: Record<string, number | null> }[] };
  if (result.summary.length === 1)
    for (const [i, property] of selected.entries()) {
      const value = result.summary[0].values["lcp" + i];
      if (typeof value === "number" && Number.isFinite(value) && value > 0) values.set(property.site, Math.round(value));
    }
  return values;
}

export async function websiteMetrics(query: Parameters<typeof resolveWindow>[0], now = new Date()) {
  const range = resolveWindow(query, now).current;
  const leads = await loadInsightsCatalog()
    .then((c) => loadLeadFacts(c, range))
    .catch(() => null);
  const [rows, main, partners] = await Promise.all([
    siteRows(range, leads),
    speedByProperty(true, range).catch(() => null),
    speedByProperty(false, range).catch(() => null),
  ]);
  return { range, rows: rows.map((row) => ({ ...row, lcp_ms: main?.get(row.site) ?? partners?.get(row.site) ?? null })) };
}
