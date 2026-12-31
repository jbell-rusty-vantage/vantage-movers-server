import { getMasterBookedSheetContainerId, getMasterLeadsSheetContainerId } from "../../config/domain";
import { escapeSheetTitleForRange } from "../../utils/googleSheets/ranges";
import { getSheetsClient } from "./auth";
import { resolveCompatibleSheetTitle } from "./tabs";
import { bookedCell, cancelledCell, formatDateOnly, formatNumber } from "./projections/cells";
import {
  planExpectedSheetTabs,
  uniqueSheetContainsTabs,
  type SheetContainsEntityModel as Model,
  type SheetContainsTabRef as Tab,
  type SheetContainsRecordFlags,
} from "./expectedSheetTabs";
import { loadDocuments, type SheetContainsInput } from "./sheetContains";

export type RecordData = SheetContainsRecordFlags & {
  _id: unknown;
  booked?: unknown;
  booked_lead?: unknown;
  cancelled?: unknown;
  lead_model?: Model;
  lead_ref?: unknown;
  is_leadless_booking?: boolean;
  is_referral_booking?: boolean;
  book_date?: Date;
  cancel_date?: Date;
  job_no?: string | null;
  refund_amount?: number;
  deposit_amount?: number;
  total_binder_amount?: number;
  sheet_sync?: { target: string; status: string; row_number?: number }[];
};
type Row = { row: number; cells: Record<string, string> };
type Dependencies = {
  load: (model: Model, ids: string[]) => Promise<RecordData[]>;
  read: (tab: Tab, wanted: Set<string>) => Promise<Row[]>;
};
type Reference = { model: Model; id: string };
type Target = Reference & {
  workbook: string;
  tab: string;
  rows: number[];
  fields: string[];
  saved?: string;
  status: "Verified" | "Skipped" | "Unavailable" | "Missing" | "Duplicate" | "Misplaced" | "Mismatch";
};
const ref = (model: Model, id: unknown): Reference => ({ model, id: String(id) });
const key = (r: Reference) => r.model + ":" + r.id;
const leadModel = (model?: Model) => model === "FormLead" || model === "CallLead";
const link = (d: RecordData) => (d.lead_ref && leadModel(d.lead_model) ? ref(d.lead_model!, d.lead_ref) : undefined);

function links(model: Model, d: RecordData) {
  const lead = link(d);
  return [
    ...(lead ? [lead] : []),
    ...(model === "CancelledLead" && d.booked_lead ? [ref("BookedLead", d.booked_lead)] : []),
    ...(d.booked ? [ref("BookedLead", d.booked)] : []),
    ...(d.cancelled ? [ref("CancelledLead", d.cancelled)] : []),
  ];
}

function expected(model: Model, d: RecordData, get: (r: Reference) => RecordData | undefined): Record<string, string> {
  const date = (value?: Date) => (value ? formatDateOnly(value) : "");
  if (model === "CancelledLead")
    return {
      "Job No": d.job_no ?? "",
      "Cancel Date": date(d.cancel_date),
      "Lead Mongo ID": String(d.lead_ref ?? ""),
      "Refund Amount": formatNumber(d.refund_amount),
    };
  if (model === "BookedLead")
    return {
      "Job No": d.job_no ?? "",
      "Book Date": date(d.book_date),
      "Mongo Lead ID": String(d.lead_ref ?? ""),
      "Binder Amount": formatNumber(d.total_binder_amount),
      "Deposit Amount": formatNumber(d.deposit_amount),
      Cancelled: cancelledCell(Boolean(d.cancelled)),
    };
  return {
    Booked: bookedCell(Boolean(d.booked)),
    "Booked Date": date(d.booked ? get(ref("BookedLead", d.booked))?.book_date : undefined),
    Cancelled: cancelledCell(Boolean(d.cancelled)),
  };
}

function brokenLinks(model: Model, d: RecordData, get: (r: Reference) => RecordData | undefined) {
  const issues: string[] = [];
  const booking = model === "BookedLead" ? d : get(ref("BookedLead", d.booked_lead ?? d.booked));
  if (model === "CancelledLead") {
    if (!booking || String(booking.cancelled) !== String(d._id)) issues.push("Booking cancellation link");
    if (String(d.lead_ref ?? "") !== String(booking?.lead_ref ?? "") || (d.lead_ref && d.lead_model !== booking?.lead_model))
      issues.push("Lead link");
    if (!d.cancel_date) issues.push("Cancel Date");
  }
  if (model === "BookedLead") {
    if (!d.is_leadless_booking && !d.is_referral_booking && !link(d)) issues.push("Lead link");
    if (!d.book_date) issues.push("Book Date");
  }
  if (!leadModel(model) && !d.job_no) issues.push("Job No");
  if (leadModel(model) && (d.booked || d.cancelled)) {
    if (!booking || String(booking.lead_ref) !== String(d._id) || booking.lead_model !== model) issues.push("Booked link");
    if (String(booking?.cancelled ?? "") !== String(d.cancelled ?? "")) issues.push("Cancellation link");
  }
  if (booking && link(booking)) {
    const lead = get(link(booking)!);
    if (String(lead?.booked) !== String(booking._id)) issues.push("Retained booking");
    if (String(lead?.cancelled ?? "") !== String(booking.cancelled ?? "")) issues.push("Lead cancellation");
  }
  if (model === "BookedLead" && d.cancelled && String(get(ref("CancelledLead", d.cancelled))?.booked_lead) !== String(d._id))
    issues.push("Cancellation link");
  return issues;
}

function normalize(field: string, input: string) {
  const v = input.trim();
  if (!v) return "";
  if (field.endsWith("Date")) {
    if (/^\d{5}(?:\.0+)?$/.test(v)) return new Date((Number(v) - 25569) * 86400000).toISOString().slice(0, 10);
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
    if (m) return m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0");
  }
  if (field.endsWith("Amount") && /^\$?-?\d+(?:,\d{3})*(?:\.\d+)?$/.test(v)) return Number(v.replace(/[$,]/g, "")).toFixed(2);
  return v.toLowerCase();
}

// One values request per applicable tab, independent of selection size. Read only evidence columns.
// Validate their header cells in the same snapshot. Never return the values or provider errors.
async function readColumns(tab: Tab, wanted: Set<string>): Promise<Row[]> {
  const sheets = getSheetsClient();
  const spreadsheetId = tab.workbook === "master_leads" ? getMasterLeadsSheetContainerId() : getMasterBookedSheetContainerId();
  const title = await resolveCompatibleSheetTitle(sheets, spreadsheetId, tab.tabName);
  const names = [
    "Mongo ID",
    ...Object.keys(
      expected(
        tab.target === "master_booked" ? "BookedLead" : tab.target === "master_cancelled" ? "CancelledLead" : "FormLead",
        { _id: "" },
        () => undefined,
      ),
    ),
  ];
  const ranges = names.map((name) => {
    const i = tab.headers.indexOf(name);
    if (i < 0 || i >= 26) throw Error("Unsupported projection");
    const c = String.fromCharCode(65 + i);
    return escapeSheetTitleForRange(title) + "!" + c + ":" + c;
  });
  const response = await sheets.spreadsheets.values.batchGet({
    spreadsheetId,
    ranges,
    majorDimension: "COLUMNS",
    valueRenderOption: "UNFORMATTED_VALUE",
  });
  const columns = names.map((name, i) => {
    const col = response.data.valueRanges?.[i]?.values?.[0];
    if (!col || col[0] !== name) throw Error("Header unavailable");
    return col;
  });
  const result: Row[] = [];
  columns[0].forEach((id, i) => {
    if (wanted.has(String(id)))
      result.push({ row: i + 1, cells: Object.fromEntries(names.map((name, j) => [name, String(columns[j][i] ?? "")])) });
  });
  return result;
}

export async function verifyFields(input: SheetContainsInput, deps: Dependencies = { load: loadDocuments, read: readColumns }) {
  const roots = [...new Set(input.ids)].map((id) => ref(input.entity_model, id));
  const records = new Map<string, RecordData>();
  const get = (r: Reference) => records.get(key(r));
  const visited = new Set<string>();
  let pending = roots;
  // Each chain is at most cancellation → booking → lead. Never recursively chase bad links.
  for (let depth = 0; depth <= 2 && pending.length; depth++) {
    const grouped = new Map<Model, string[]>();
    for (const r of pending) {
      if (visited.has(key(r))) continue;
      visited.add(key(r));
      grouped.set(r.model, [...(grouped.get(r.model) ?? []), r.id]);
    }
    pending = [];
    for (const [model, ids] of grouped) {
      for (const doc of await deps.load(model, ids)) {
        records.set(key(ref(model, doc._id)), doc);
        pending.push(...links(model, doc));
      }
    }
  }
  const reads = new Map<string, Promise<Row[] | null>>();
  const wanted = new Set(Array.from(records.values(), (d) => String(d._id)));
  const check = async (r: Reference): Promise<Target[]> => {
    const d = get(r);
    const base = { ...r, workbook: leadModel(r.model) ? "Master Leads" : "Master Booked", tab: "", rows: [], fields: [] };
    if (!d) return [{ ...base, status: "Missing", fields: ["Mongo record"] }];
    const plan = planExpectedSheetTabs(r.model, d);
    const issues = brokenLinks(r.model, d, get);
    if (plan.skipReason)
      return [{ ...base, status: issues.length ? "Mismatch" : "Skipped", fields: [...issues, plan.skipReason] }];
    const fields = expected(r.model, d, get);
    const targets: Target[] = [];
    const tabs = uniqueSheetContainsTabs(plan);
    if (!leadModel(r.model))
      tabs.push({
        ...planExpectedSheetTabs(r.model === "BookedLead" ? "CancelledLead" : "BookedLead").expected[0],
        role: "sibling",
      });
    for (const tab of tabs) {
      const k = tab.workbook + ":" + tab.tabName;
      if (!reads.has(k))
        reads.set(
          k,
          deps.read(tab, wanted).catch(() => null),
        );
      const data = await reads.get(k);
      const matches = data?.filter((row) => row.cells["Mongo ID"] === r.id) ?? [];
      const sibling = tab.role === "sibling";
      if (sibling && data && !matches.length) continue;
      const different = [...issues];
      if (matches.length === 1 && !sibling)
        for (const [name, value] of Object.entries(fields)) {
          const cell = matches[0].cells[name];
          if (cell === undefined || normalize(name, cell) !== normalize(name, value)) different.push(name);
        }
      targets.push({
        ...r,
        workbook: tab.workbookTitle,
        tab: tab.tabName,
        rows: matches.slice(0, 5).map((m) => m.row),
        fields: different,
        saved: d.sheet_sync?.find((s) => s.target === tab.target)?.status,
        status: !data
          ? "Unavailable"
          : sibling
            ? "Misplaced"
            : !matches.length
              ? "Missing"
              : matches.length > 1
                ? "Duplicate"
                : different.length
                  ? "Mismatch"
                  : "Verified",
      });
    }
    return targets;
  };
  const items = await Promise.all(
    roots.map(async (root) => {
      const chain = new Map([[key(root), root]]);
      for (const r of chain.values()) {
        const d = get(r);
        if (d) for (const child of links(r.model, d)) chain.set(key(child), child);
      }
      const targets = (await Promise.all([...chain.values()].map(check))).flat();
      const outcome = targets.some((t) => t.status !== "Verified" && t.status !== "Skipped")
        ? "Issues"
        : targets.some((t) => t.status === "Verified")
          ? "Verified"
          : "Skipped";
      return { id: root.id, entity_model: root.model, outcome, targets };
    }),
  );
  return { entity_model: input.entity_model, checked_at: new Date().toISOString(), items };
}
