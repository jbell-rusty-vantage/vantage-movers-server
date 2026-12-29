/**
 * One sale, or a few days of sales, across the four places that record it: the Owner's sheet, Vantage's Mongo
 * records, Master Booked and Master Leads. ChatGPT, Codex and Claude read it through the MCP. It writes nothing.
 *
 * Compare's classifier names what differs between the sheet, Vantage and Granot; `verifyFields` checks that the
 * Master sheets show what Mongo holds. Neither side is corrected here.
 */
import type { Db } from "mongodb";
import { getOwnerBookedDealsSheetId } from "../../config/domain";
import { verifyFields } from "../googleSheets/verifyFields";
import { bookingJobDigits } from "../bookings/bookingIdentity";
import { classifyBookingCompare, type CompareResult, type Severity } from "./classify";
import { sidesOf, type ConflictSides } from "./conflicts";
import { buildCompareInputs, loadCompareRecords, type CompareRecords } from "./loadInputs";
import { readOwnerWorkbook, type OwnerWorkbook } from "./ownerWorkbook";
import { COMPARE_WINDOW, mongoCompareStateStore, type CompareStateStore } from "./run";

type Verified = Awaited<ReturnType<typeof verifyFields>>["items"][number];
export type MasterCheck = {
  outcome: Verified["outcome"] | "Unavailable";
  /** One line per Master sheet row that should exist, for the booking and everything linked to it. */
  rows: Array<{ record: "booking" | "lead" | "cancellation"; workbook: string; tab: string; status: Verified["targets"][number]["status"]; rows: number[]; problems: string[] }>;
};
export type ComparedSale = {
  sale_id: string; job_no: string | null; book_date: string | null;
  verdict: "all_agree" | "differences" | "not_in_vantage" | "not_on_owner_sheet";
  owner_sheet: ConflictSides["owner"]; owner_refunds: ConflictSides["owner_refunds"];
  vantage: ConflictSides["vantage"]; granot: ConflictSides["granot"];
  /** Compare's findings. `info` ones are small and do not change the verdict. */
  differences: Array<{ kind: string; detail: string; severity: Severity; amount: number; expected: "owner" | "granot" | null; other_job: string | null }>;
  /** Null when Vantage has no booking, so the Master sheets have nothing to show. */
  master_sheets: MasterCheck | null;
};
export type RecordComparison = {
  checked_at: string; covered_from: string;
  totals: { sales: number } & Record<ComparedSale["verdict"], number>;
  sales: ComparedSale[];
};
export type ComparisonScope = { job_no: string } | { from: string; to: string };

const RECORD = { BookedLead: "booking", CancelledLead: "cancellation", FormLead: "lead", CallLead: "lead" } as const;

function inScope(r: CompareResult, scope: ComparisonScope): boolean {
  if ("job_no" in scope) {
    const digits = bookingJobDigits(scope.job_no.replace(/\s+/g, ""));
    return Boolean(digits) && [r.key, bookingJobDigits(r.vantage?.job_no), ...r.flags.map((f) => bookingJobDigits(f.other_job))].includes(digits);
  }
  const date = r.owner?.book_date ?? r.vantage?.book_date;
  return Boolean(date && date >= scope.from && date <= scope.to);
}

function masterCheck(item: Verified | undefined): MasterCheck {
  if (!item) return { outcome: "Unavailable", rows: [] };
  return {
    outcome: item.outcome,
    rows: item.targets.map((t) => ({ record: RECORD[t.model], workbook: t.workbook, tab: t.tab, status: t.status, rows: t.rows, problems: t.fields })),
  };
}

function verdict(r: CompareResult, master: MasterCheck | null): ComparedSale["verdict"] {
  if (!r.vantage) return "not_in_vantage";
  if (!r.owner) return "not_on_owner_sheet";
  // An unread sheet is not agreement.
  return r.flags.some((f) => f.severity !== "info") || !["Verified", "Skipped"].includes(master!.outcome) ? "differences" : "all_agree";
}

export type RecordComparisonDeps = {
  state?: Pick<CompareStateStore, "switches">;
  sheetId?: () => string | undefined;
  load?: (sheetId: string) => Promise<{ workbook: OwnerWorkbook; records: CompareRecords }>;
  verify?: (ids: string[]) => Promise<Verified[]>;
  now?: () => Date;
};

export async function compareBookingRecords(
  db: Db,
  scope: ComparisonScope,
  deps: RecordComparisonDeps = {},
): Promise<{ status: "disabled" | "not_connected" } | { status: "ok"; data: RecordComparison }> {
  if (!(await (deps.state ?? mongoCompareStateStore(db)).switches()).run) return { status: "disabled" };
  const sheetId = (deps.sheetId ?? getOwnerBookedDealsSheetId)();
  if (!sheetId) return { status: "not_connected" };
  const checkedAt = (deps.now ?? (() => new Date()))();
  const { workbook, records } = await (deps.load ?? (async (id) => {
    const [book, rows] = await Promise.all([readOwnerWorkbook(id), loadCompareRecords()]);
    return { workbook: book, records: rows };
  }))(sheetId);
  const { vantage, granot, sourceKey, agentKey } = buildCompareInputs(records);
  const results = classifyBookingCompare({ owner: workbook.rows, vantage, granot }, { ...COMPARE_WINDOW, sourceKey, agentKey })
    .filter((r) => (r.owner || r.vantage || "job_no" in scope) && inScope(r, scope));

  const ids = [...new Set(results.flatMap((r) => r.vantage?.id ?? []))];
  const verified = new Map((ids.length
    ? await (deps.verify ?? (async (list) => (await verifyFields({ entity_model: "BookedLead", ids: list })).items))(ids)
    : []).map((item) => [item.id, item]));

  const sales = results.map((r): ComparedSale => {
    const sides = sidesOf(r);
    const master = r.vantage ? masterCheck(verified.get(r.vantage.id)) : null;
    return {
      sale_id: r.key, job_no: r.vantage?.job_no?.trim() || r.job, book_date: r.owner?.book_date ?? r.vantage?.book_date ?? null,
      verdict: verdict(r, master), owner_sheet: sides.owner, owner_refunds: sides.owner_refunds, vantage: sides.vantage, granot: sides.granot,
      differences: r.flags.map((f) => ({ kind: f.kind, detail: f.detail, severity: f.severity, amount: f.amount_at_stake, expected: f.expected ?? null, other_job: f.other_job ?? null })),
      master_sheets: master,
    };
  });
  const count = (v: ComparedSale["verdict"]) => sales.filter((sale) => sale.verdict === v).length;
  return {
    status: "ok",
    data: {
      checked_at: checkedAt.toISOString(), covered_from: COMPARE_WINDOW.from,
      totals: { sales: sales.length, all_agree: count("all_agree"), differences: count("differences"), not_in_vantage: count("not_in_vantage"), not_on_owner_sheet: count("not_on_owner_sheet") },
      sales,
    },
  };
}
