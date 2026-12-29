/**
 * Read-only reader for the Owner's "Booked Deal Form (Responses)" workbook (B7b).
 *
 * It has its own Sheets client with the `spreadsheets.readonly` scope, so nothing here can write to
 * the Owner's sheet. One `values.batchGet` reads the four tabs. Every column Compare uses must be
 * present by header name: a renamed or removed column fails the run with its name, never reads as blank.
 */
import type { sheets_v4 } from "googleapis";
import { google } from "../googleAuth/googleClient";
import { createGoogleServiceAccountAuth } from "../googleAuth/serviceAccount";
import { formatGoogleApiError } from "../googleSheets/diagnostics";
import { withSheetsRetry } from "../googleSheets/retry";
import type { OwnerWorkbookRows } from "./classify";

export const OWNER_SHEET_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";

export type OwnerWorkbookErrorCode = "not_shared" | "not_found" | "tab_missing" | "column_missing" | "tab_empty";
/** The message is safe to store and show: tab and column names only, never a cell value. */
export class OwnerWorkbookError extends Error {
  constructor(readonly code: OwnerWorkbookErrorCode, message: string) {
    super(message);
    this.name = "OwnerWorkbookError";
  }
}

const TABS = {
  booked: {
    title: "Booked Deals",
    columns: {
      timestamp: "Timestamp", agent: "Agent", date: "Book Date", job: "Job Number", customer: "Customer Name",
      binder: "Binder Amount", deposit: "Deposit Amount", source: "Lead Source", refunded: "Refunded",
    },
  },
  qa: {
    title: "QA Deals",
    columns: { timestamp: "Timestamp", agent: "Agent", date: "QA Date", job: "Job Number", customer: "Customer Name", amount: "QA Amount" },
  },
  auto: {
    title: "Auto Deals",
    columns: { timestamp: "Timestamp", agent: "Agent", date: "Book Date", job: "Job Number", customer: "Customer Name", deposit: "Deposit" },
  },
  refunds: {
    title: "Refunds",
    columns: { timestamp: "Timestamp", date: "Refund Request Date", status: "Status", job: "Job Number", customer: "Customer Name", amount: "Deposit Amount" },
  },
} as const;
/** Booked Deals columns only filing needs. Compare must keep running without them, so a missing one reads as blank. */
const FILING_COLUMNS = { merchant: "Merchant", lid: "LID" } as const;
type TabKey = keyof typeof TABS;
const TAB_KEYS = Object.keys(TABS) as TabKey[];

/** A cell Compare could not read. Its date reads as "" (the row is out of scope) or its amount as 0. */
export type OwnerCellIssue = { tab: string; row: number; column: string; reason: "unreadable_date" | "unreadable_amount" };
export type OwnerWorkbook = {
  rows: OwnerWorkbookRows;
  rows_per_tab: Record<TabKey, number>;
  issues: OwnerCellIssue[];
};

const text = (v: unknown) => String(v ?? "").trim();
/** "Job Number:" and "Job  Number" are the same column. */
const header = (v: unknown) => text(v).replace(/\s+/g, " ").replace(/\s*:$/, "").toLowerCase();

/** "9/10/2026 10:42:52", "9/10/26" or "2026-09-10" → "2026-09-10"; "" when it is not a real date. */
export function ownerIsoDate(v: unknown): string {
  const s = text(v);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?!\d)/.exec(s);
  if (!iso && !us) return "";
  const [y, m, d] = iso ? [iso[1]!, iso[2]!, iso[3]!] : [us![3]!.length === 2 ? `20${us![3]}` : us![3]!, us![1]!, us![2]!];
  const date = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === date ? date : "";
}

/** "$1,002.00" → 1002; blank → 0; anything else that is not a number → null. */
export function ownerMoney(v: unknown): number | null {
  const s = text(v).replace(/[$,\s]/g, "");
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** Pure: `values.batchGet` value ranges, in `TAB_KEYS` order, to classifier rows. */
export function parseOwnerWorkbook(tabs: Record<TabKey, unknown[][]>): OwnerWorkbook {
  const issues: OwnerCellIssue[] = [];
  const read = <K extends TabKey>(key: K) => {
    const { title, columns } = TABS[key];
    const [head, ...body] = tabs[key];
    if (!head?.length) throw new OwnerWorkbookError("tab_empty", `Owner workbook tab "${title}" is empty`);
    const names = head.map(header);
    const at = Object.fromEntries(Object.entries(columns).map(([field, label]) => {
      const index = names.indexOf(header(label));
      if (index < 0) throw new OwnerWorkbookError("column_missing", `Owner workbook tab "${title}": column "${label}" is missing`);
      return [field, index];
    })) as Record<keyof (typeof TABS)[K]["columns"], number>;
    return body.flatMap((cells, i) => {
      if (!cells.some((c) => text(c))) return [];
      const row = i + 2;
      const cell = (field: keyof typeof at) => text(cells[at[field]]);
      const label = (field: keyof typeof at) => String(columns[field as keyof typeof columns]);
      return [{
        row,
        cell,
        amount: (field: keyof typeof at) => {
          const n = ownerMoney(cell(field));
          if (n === null) issues.push({ tab: title, row, column: label(field), reason: "unreadable_amount" });
          return n ?? 0;
        },
        /** The form's own timestamp stands in for a blank or unreadable date. */
        date: () => {
          const iso = ownerIsoDate(cell("date" as keyof typeof at)) || ownerIsoDate(cell("timestamp" as keyof typeof at));
          if (!iso) issues.push({ tab: title, row, column: label("date" as keyof typeof at), reason: "unreadable_date" });
          return iso;
        },
      }];
    });
  };
  const bookedHead = (tabs.booked[0] ?? []).map(header);
  const filing = (row: number, field: keyof typeof FILING_COLUMNS) => {
    const index = bookedHead.indexOf(header(FILING_COLUMNS[field]));
    return index < 0 ? "" : text(tabs.booked[row - 1]?.[index]);
  };
  const booked = read("booked").map((r) => ({
    row: r.row, job: r.cell("job"), book_date: r.date(), agent: r.cell("agent"), customer: r.cell("customer"),
    deposit: r.amount("deposit"), binder: r.amount("binder"), source: r.cell("source"), refunded: r.cell("refunded"),
    merchant: filing(r.row, "merchant"), lid: filing(r.row, "lid"),
  }));
  const qa = read("qa").map((r) => ({
    row: r.row, job: r.cell("job"), date: r.date(), agent: r.cell("agent"), customer: r.cell("customer"), amount: r.amount("amount"),
  }));
  const auto = read("auto").map((r) => ({
    row: r.row, job: r.cell("job"), book_date: r.date(), agent: r.cell("agent"), customer: r.cell("customer"), deposit: r.amount("deposit"),
  }));
  const refunds = read("refunds").map((r) => ({
    row: r.row, job: r.cell("job"), date: r.date(), customer: r.cell("customer"), amount: r.amount("amount"), status: r.cell("status"),
  }));
  return {
    rows: { booked, qa, auto, refunds },
    rows_per_tab: { booked: booked.length, qa: qa.length, auto: auto.length, refunds: refunds.length },
    issues,
  };
}

let client: sheets_v4.Sheets | null = null;
function readonlySheets(): sheets_v4.Sheets {
  client ??= google.sheets({ version: "v4", auth: createGoogleServiceAccountAuth([OWNER_SHEET_SCOPE]) } as unknown as sheets_v4.Options);
  return client;
}

export async function readOwnerWorkbook(
  spreadsheetId: string,
  sheets: Pick<sheets_v4.Sheets, "spreadsheets"> = readonlySheets(),
): Promise<OwnerWorkbook> {
  let ranges: sheets_v4.Schema$ValueRange[];
  try {
    const { data } = await withSheetsRetry("booking_compare.owner_workbook", () => sheets.spreadsheets.values.batchGet({
      spreadsheetId,
      ranges: TAB_KEYS.map((key) => `'${TABS[key].title}'`),
      valueRenderOption: "FORMATTED_VALUE",
    }));
    ranges = data.valueRanges ?? [];
  } catch (error) {
    const { status, code, message } = formatGoogleApiError(error);
    const http = Number(status ?? code);
    if (http === 403) throw new OwnerWorkbookError("not_shared", "The Owner workbook is not shared with the Sheets service account");
    if (http === 404) throw new OwnerWorkbookError("not_found", "The Owner workbook was not found (check OWNER_BOOKED_DEALS_SHEET_ID)");
    if (http === 400 && /unable to parse range/i.test(message)) {
      const title = TAB_KEYS.map((key) => TABS[key].title).find((t) => message.includes(t));
      throw new OwnerWorkbookError("tab_missing", `Owner workbook tab ${title ? `"${title}"` : "(unknown)"} is missing`);
    }
    throw error;
  }
  return parseOwnerWorkbook(
    Object.fromEntries(TAB_KEYS.map((key, i) => [key, ranges[i]?.values ?? []])) as Record<TabKey, unknown[][]>,
  );
}
