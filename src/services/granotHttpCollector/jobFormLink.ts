import * as cheerio from "cheerio";
import { jobNumbersEquivalent, normalizeJobNo } from "../bookings/bookingIdentity";

export const GRANOT_ORIGIN = "https://eagle.hellomoving.com";
export type VerifiedGranotJobLink = { job_no: string; url: string };

export function verifiedJobLinkFromPage(html: string, requestedJob: string): VerifiedGranotJobLink | null {
  const $ = cheerio.load(html);
  const labels = $("td").toArray().filter(cell => /^Job No:\s*$/i.test($(cell).text().trim()));
  if (labels.length !== 1) return null;
  const actual = $(labels[0]!).next().text().replace(/\s/g, "");
  if (!jobNumbersEquivalent(normalizeJobNo(actual), normalizeJobNo(requestedJob))) return null;
  const paths = [...new Set(html.match(/\/wc\.dll\?mpcharge~chargeswc~[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/gi) ?? [])];
  if (paths.length !== 1) return null;
  return { job_no: actual, url: `${GRANOT_ORIGIN}${paths[0]}` };
}
