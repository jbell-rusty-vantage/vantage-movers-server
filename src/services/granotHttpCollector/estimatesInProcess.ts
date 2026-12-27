import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import type { Element } from "domhandler" with { "resolution-mode": "import" };
import { logger } from "../../logger";
import { parseGranotCityState, parseGranotZip } from "../../utils/location/granotLocation";
import { STATE_TO_CODE } from "../../utils/location/stateNamesToCodes";
import {
  getGranotDateWindowProblem,
  GranotUnverifiedPageError,
  GranotCollectorError,
  openGranotAuthenticatedSession,
  type GranotAuthenticatedSession,
  type GranotCollectorCredentials,
  type GranotCollectorDependencies,
  type GranotReportRow,
  type GranotSourceCollection,
} from "./index";

import { collectVerifiedEstimates, type EstimatesCollectionControls } from "./estimatesCollection";

export type { EstimatesCollectionCoverage } from "./estimatesCollection";

const REQUIRED_HEADERS = ["job_no", "open_date", "follow_up", "user", "customer", "source", "ref_no", "email", "phone1", "phone2", "move_date", "cf"];
const SPLIT_LOCATIONS = ["from_city", "from_state", "from_zip", "to_city", "to_state", "to_zip"];
const STATE_CODES = new Set(Object.values(STATE_TO_CODE));

/** The combined report renders both endpoints as "City , ST ZIP". Never guess partial routes. */
function combinedLocation(cell: string | undefined) {
  const match = cell?.match(/^([^,]+,\s*[A-Za-z]{2})\s+(\d{5})$/);
  if (!match) return;
  const location = parseGranotCityState(match[1]);
  const zip = parseGranotZip(match[2]);
  if (!location || !zip || !STATE_CODES.has(location.state) || !/\p{L}/u.test(location.city)) return;
  return { ...location, zip };
}

export type EstimatesCollectionRequest = EstimatesCollectionControls & {
  additionalDateWindows?: Array<{ from: string; to: string }>;
  dateWindow: { from: string; to: string };
  credentials: GranotCollectorCredentials;
};

/** One Granot login shared by every Estimates collection in a consumer wake-up (memory only). */
type SharedGranotSession = { session?: GranotAuthenticatedSession; transport: typeof fetch };
const sharedGranotSession = new AsyncLocalStorage<SharedGranotSession>();

/**
 * Runs `work` with one Granot login shared by every Estimates collection inside it. Each run still
 * sends its requests through its own transport (lease checks, Pool request budget). A collection
 * error drops the session, so the next collection logs in again. The session is never stored.
 */
export function withSharedGranotSession<T>(work: () => Promise<T>): Promise<T> {
  return sharedGranotSession.run({ transport: globalThis.fetch }, work);
}

/**
 * Follow-Up Estimates on Estimates in Process. Reuses the two-page login.
 */
export async function collectEstimatesInProcess(
  input: EstimatesCollectionRequest,
  dependencies: GranotCollectorDependencies = {},
): Promise<GranotSourceCollection[]> {
  const dateProblem = getGranotDateWindowProblem(input.dateWindow);
  if (dateProblem) {
    throw new GranotCollectorError("invalid_request", dateProblem);
  }
  let transportRequests = 0;
  const budgetedDependencies: GranotCollectorDependencies = input.selection === 'pool' ? {
    ...dependencies,
    fetch: async (url, init) => {
      if (++transportRequests > 256) throw new GranotCollectorError('schema_drift', 'Pool transport request budget exhausted');
      return (dependencies.fetch ?? globalThis.fetch)(url, init);
    },
  } : dependencies;
  try {
    return await collectEstimatesInProcessOnce(input, budgetedDependencies);
  } catch (error) {
    const shared = sharedGranotSession.getStore();
    if (shared) shared.session = undefined;
    if (!(error instanceof GranotCollectorError) ||
        (error.code !== "invalid_session" && !(error instanceof GranotUnverifiedPageError))) {
      throw error;
    }
    logger.warn({ msg: "granot_estimates.session_retry", code: error.code });
  }
  return collectEstimatesInProcessOnce(input, budgetedDependencies);
}

async function collectEstimatesInProcessOnce(
  input: EstimatesCollectionRequest,
  dependencies: GranotCollectorDependencies,
): Promise<GranotSourceCollection[]> {
  const transport = dependencies.fetch ?? globalThis.fetch;
  const guardedDependencies = input.beforeRequest ? {
    ...dependencies,
    fetch: (async (url, init) => {
      await input.beforeRequest?.();
      const response = await transport(url, init);
      await input.beforeRequest?.();
      return response;
    }) as typeof fetch,
  } : dependencies;
  const shared = sharedGranotSession.getStore();
  let session: GranotAuthenticatedSession;
  if (shared) {
    shared.transport = guardedDependencies.fetch ?? globalThis.fetch;
    session = shared.session ??= await openGranotAuthenticatedSession(input.credentials, {
      ...guardedDependencies,
      fetch: ((url, init) => shared.transport(url, init)) as typeof fetch,
    });
  } else {
    session = await openGranotAuthenticatedSession(input.credentials, guardedDependencies);
  }
  for (const window of input.additionalDateWindows ?? []) {
    const problem = getGranotDateWindowProblem(window);
    if (problem) throw new GranotCollectorError("invalid_request", problem);
  }
  return collectVerifiedEstimates(session, input.dateWindow, { ...input, beforeRequest: undefined });
}

export function parseEstimatesInProcessHtml(html: string): {
  recognized: boolean;
  sources: GranotSourceCollection[];
  diagnostics: string[];
  reportedTotal: number | null;
  pageNumber: number | null;
  pageCount: number | null;
  rowCount: number;
} {
  const $ = cheerio.load(html);
  $("script,style").remove();
  $("p,div,h1,h2,h3").prepend(" ").append(" ");
  const text = $("body").text().replace(/\s+/g, " ");
  const diagnostics: string[] = [];
  const totals = [...text.matchAll(/Total\s+of:\s*([\d,]+)\s+Transactions/gi)].map(m => Number(m[1]!.replaceAll(',', '')));
  if (new Set(totals).size > 1) diagnostics.push("conflicting_transaction_totals");
  const summaries = [...text.matchAll(/\bPage\s+(\d+)\s+(?:of|\/)\s*(\d+)\b/gi)];
  const pageNumber = summaries.length ? Number(summaries[0]![1]) : null;
  const pageCount = summaries.length ? Number(summaries[0]![2]) : null;
  if (summaries.some(m => Number(m[1]) !== pageNumber || Number(m[2]) !== pageCount) || (pageNumber !== null && (pageNumber < 1 || pageNumber > pageCount!))) diagnostics.push("invalid_page_summary");
  const pager = $('a,button,input,select').toArray().some(el => /^(next|previous|prev|first|last|[<>]{1,2})$/i.test($(el).text().trim() || $(el).attr('value') || '') || /next|prev/i.test($(el).attr('rel') ?? '') || /^(page|pageno|page_no|offset)$/i.test($(el).attr('name') ?? ''));
  if (pager && pageCount === null) diagnostics.push("unsupported_pagination");
  const result = { recognized: false, sources: [] as GranotSourceCollection[], diagnostics, reportedTotal: totals[0] ?? null, pageNumber, pageCount, rowCount: 0 };
  const candidates: Array<{ table: Element; headerRow: Element }> = [];
  $("table").each((_index, element) => {
    for (const row of ownRows($, element)) {
      const headers = headerNames($, row);
      if (headers.includes("job_no") && headers.includes("customer")) { candidates.push({ table: element, headerRow: row }); break; }
    }
  });
  if (!candidates.length && /Follow[- ]Up Estimates/i.test(text) && result.reportedTotal === 0) return { ...result, recognized: diagnostics.length === 0 };
  if (candidates.length !== 1) { diagnostics.push(candidates.length ? "multiple_results_tables" : "expected_results_table_missing"); return result; }
  const { table, headerRow } = candidates[0]!;
  const headers = headerNames($, headerRow);
  const splitCount = SPLIT_LOCATIONS.filter(header => headers.includes(header)).length;
  const combined = headers.includes("origin") && headers.includes("destination") && splitCount === 0;
  const split = splitCount === SPLIT_LOCATIONS.length && !headers.includes("origin") && !headers.includes("destination");
  if ((!combined && !split) || REQUIRED_HEADERS.some(header => !headers.includes(header)) || headers.filter(Boolean).length !== new Set(headers.filter(Boolean)).size || headers.includes("no")) {
    diagnostics.push("required_headers_missing_or_ambiguous"); return result;
  }
  const rows = ownRows($, table), headerIndex = rows.indexOf(headerRow);
  const grouped = new Map<string, GranotReportRow[]>();
  for (const [offset, row] of rows.slice(headerIndex + 1).entries()) {
    const cells = directCellTexts($, row);
    if (!cells.some(Boolean)) continue;
    const raw: Record<string, string> = {};
    headers.forEach((header, index) => { if (header) raw[header] = cells[index] ?? ""; });
    if (!raw.job_no?.trim() && (/^totals?$/i.test(raw.customer ?? '') || cells.every((cell,index) => !cell || ['cf','miles','lbs','rate','estimate'].includes(headers[index] ?? '')))) continue;
    if (cells.length !== headers.length) { diagnostics.push("data_row_cell_count_mismatch"); continue; }
    for (const field of ["job_no", "email", "move_date"]) {
      const cell = $(row).children("th,td").get(headers.indexOf(field));
      if (!cell) continue;
      const clone = $(cell).clone();
      clone.find("table").remove();
      clone.find("br").replaceWith("\u241e");
      const lines = clone.text().replace(/\u00a0/g, " ").split("\u241e").map(line => line.replace(/\s+/g, " ").trim());
      raw[`${field}_evidence`] = cells[headers.indexOf(field)] ?? "";
      raw[field] = lines[0] ?? "";
      raw[field === "move_date" ? "move_date_end_evidence" : `${field}_annotation_evidence`] = lines.slice(1).filter(Boolean).join(" ");
    }
    if (combined) {
      const from = combinedLocation(raw.origin), to = combinedLocation(raw.destination);
      if (from && to) {
        Object.assign(raw, {
          from_city: from.city, from_state: from.state, from_zip: from.zip,
          to_city: to.city, to_state: to.state, to_zip: to.zip,
        });
      }
    }
    const values = adaptEstimatesRow(raw);
    if (combined && !raw.from_city) values.estimates_hold_reason ??= "invalid_combined_location";
    if (!values.job_no) values.estimates_hold_reason = "missing_job_number";
    else if (!values.source) values.estimates_hold_reason = "missing_source";
    else if (!values.open_date || getGranotDateWindowProblem({ from:values.open_date, to:values.open_date })) values.estimates_hold_reason = "invalid_open_date";
    const rowIndex = headerIndex + 1 + offset;
    const source = values.source ?? "", list = grouped.get(source) ?? [];
    list.push({ id: `estimates:${rowIndex}:${values.job_no ?? 'missing'}`, rowIndex, values });
    grouped.set(source, list);
    result.rowCount++;
  }
  if (!result.rowCount && result.reportedTotal !== 0) diagnostics.push("empty_without_explicit_zero_total");
  result.sources = [...grouped.entries()].map(([source, rows]) => collectionFor(source, rows));
  result.recognized = diagnostics.length === 0;
  return result;
}

function adaptEstimatesRow(raw: Record<string, string>): Record<string, string> {
  const values: Record<string, string> = {};
  const put = (key: string, value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed) values[key] = trimmed;
  };
  put("job_no", raw.job_no);
  for (const field of ["job_no_evidence", "job_no_annotation_evidence", "email_evidence", "email_annotation_evidence"]) put(field, raw[field]);
  put("phone", raw.phone1);
  put("phone2", raw.phone2);
  put("open_date_evidence", raw.open_date);
  const opened = raw.open_date?.match(/^(\d{1,2}\/\d{1,2}\/\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?)?$/i)?.[1];
  if (opened) {
    const [month, day, year] = opened.split('/');
    put("open_date", `${month!.padStart(2,'0')}/${day!.padStart(2,'0')}/${year}`);
  }
  put("email", raw.email);
  put("customer", raw.customer);
  put("user", raw.user);
  put("source", raw.source);
  for (const key of ["from_city", "from_state", "to_city", "to_state"]) put(key, raw[key]);
  put("from", joinCityState(raw.from_city, raw.from_state));
  put("from_zip", raw.from_zip);
  put("to", joinCityState(raw.to_city, raw.to_state));
  put("to_zip", raw.to_zip);
  put("est_cf", raw.cf);
  put("move_date_evidence", raw.move_date_evidence);
  put("move_date_end_evidence", raw.move_date_end_evidence);
  const moveDate = raw.move_date?.trim() ?? "";
  if (moveDate && !/^\s*\/\s*\/\s*$/.test(moveDate)) {
    const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(moveDate);
    const canonical = parts ? `${parts[1]!.padStart(2,"0")}/${parts[2]!.padStart(2,"0")}/${parts[3]}` : moveDate;
    put("move_date", canonical);
    if (getGranotDateWindowProblem({ from:canonical, to:canonical })) values.estimates_hold_reason = "invalid_move_date";
  }
  put("ref_no", raw.ref_no);
  put("type", raw.type);
  put("estimate", raw.estimate);
  const priority = priorityDigit(raw.follow_up);
  if (priority !== undefined) {
    values.prior = priority;
    values.priority = priority;
  } else {
    values.estimates_hold_reason = "missing_or_ambiguous_priority";
    put("follow_up", raw.follow_up);
  }
  return values;
}

function priorityDigit(followUp: string | undefined): string | undefined {
  const matches = [...(followUp ?? "").matchAll(/\bprior:\s*(\d{1,12}|Pool)(?=\s|$)/gi)].map(match => /^pool$/i.test(match[1]!) ? "9" : match[1]!);
  const markers = (followUp ?? "").match(/\bprior:/gi) ?? [];
  return markers.length === matches.length && new Set(matches).size === 1 && /^[0-9]$/.test(matches[0]!) ? matches[0] : undefined;
}

function joinCityState(city: string | undefined, state: string | undefined): string | undefined {
  const trimmedCity = city?.trim();
  const trimmedState = state?.trim();
  if (!trimmedCity || !trimmedState) return undefined;
  return `${trimmedCity}, ${trimmedState}`;
}

function collectionFor(
  sourceLabel: string,
  rows: GranotReportRow[],
): GranotSourceCollection {
  const sections = {
    bookedJobs: [] as GranotReportRow[],
    followUpEstimates: rows,
  };
  return {
    sourceLabel,
    contentHash: createHash("sha256")
      .update(JSON.stringify({ sourceLabel, sections }))
      .digest("hex"),
    sectionSchemas: {
      bookedJobs: "missing",
      followUpEstimates: rows.length > 0 ? "table" : "empty",
    },
    sections,
  };
}

function ownRows($: cheerio.CheerioAPI, table: Element): Element[] {
  return $(table)
    .find("tr")
    .filter((_index, row) => $(row).closest("table").get(0) === table)
    .toArray();
}

function headerNames($: cheerio.CheerioAPI, row: Element): string[] {
  return $(row)
    .children("th,td")
    .toArray()
    .map((cell) =>
      $(cell).find("table").length > 0
        ? ""
        : normalizeHeader(directCellText($, cell)),
    );
}

function directCellTexts($: cheerio.CheerioAPI, row: Element): string[] {
  return $(row)
    .children("th,td")
    .toArray()
    .map((cell) => directCellText($, cell));
}

function directCellText($: cheerio.CheerioAPI, cell: Element): string {
  const clone = $(cell).clone();
  clone.find("table").remove();
  return clone.text().replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "_");
}
