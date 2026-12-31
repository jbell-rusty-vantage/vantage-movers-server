/**
 * The Owner's sales for a few days, and what each one still needs before it can be filed as a booking. ChatGPT,
 * Codex and Claude read it through the MCP. It reads the Owner's sheet live and writes nothing.
 *
 * Compare's classifier decides what Vantage already holds, and `bookingLeadLookup` decides the lead, so this list
 * says what filing the same values (`lead_type: "Auto"`) would do. A missing lead never holds a sale back.
 */
import type { Db } from "mongodb";
import { getOwnerBookedDealsSheetId } from "../../config/domain";
import { logger } from "../../logger";
import { normalizeAgentName } from "../agents/agentName";
import {
  chooseBookingLead, findBookingLeads, summarizeLead, type LeadSummary, type NoLeadReason,
} from "../bookings/bookingLeadLookup";
import { listRegistryAgents, listRegistryMerchants } from "../operationsRegistry";
import { classifyBookingCompare, markedRefunded, splitRefunds, type CompareResult, type OwnerBookedRow } from "./classify";
import { cleanJob } from "./conflicts";
import { buildCompareInputs, loadCompareRecords, type CompareRecords } from "./loadInputs";
import { OWNER_MERCHANT_NAMES } from "./ownerMerchants";
import { readOwnerWorkbook, type OwnerWorkbook } from "./ownerWorkbook";
import { COMPARE_WINDOW, mongoCompareStateStore, type CompareStateStore } from "./run";

/** A week of sales fits one assistant reply. */
export const MAX_SALE_DAYS = 7;
const LEAD_LOOKUPS_AT_ONCE = 5;

type CatalogName = { name: string; normalized_name: string; name_aliases?: string[]; active: boolean };
export type SaleNote = { code: string; message: string };
export type SaleLead = { would_link: LeadSummary | null; reason: NoLeadReason | "referral" | null; suggestions: LeadSummary[] };

export type FiledSale = {
  sale_id: string; status: "filed"; job_no: string | null; customer_name: string; book_date: string; deposit_amount: number;
  booking_id: string; has_lead: boolean; cancelled: boolean;
  /** Compare's kinds for what Vantage and the sheet still disagree on, for example `money` or `agent`. */
  differences: string[];
};
export type OpenSale = {
  sale_id: string; status: "ready" | "needs_answer" | "do_not_file"; kind: "standard" | "referral";
  job_no: string | null; customer_name: string; book_date: string; agents: string[];
  binder_amount: number; deposit_amount: number; merchant: string | null; source: string | null;
  /** Why it can't be filed yet, or at all. Empty when ready. */
  reasons: SaleNote[];
  /** Worth saying, but nothing to wait for. */
  notes: SaleNote[];
  /** Null when the sale should not be filed. */
  lead: SaleLead | null;
  owner_rows: number[];
};
export type SalesToFinalize = {
  from: string; to: string; sheet_read_at: string;
  totals: { on_sheet: number; filed: number; ready: number; needs_answer: number; do_not_file: number };
  open: OpenSale[];
  filed: FiledSale[];
  /** Open Granot bookings that neither the sheet nor Vantage has. */
  granot_only: Array<{ job_no: string; customer_name: string | null; source: string | null; opened_on: string }>;
  /** Booked Deals rows with no readable date: they belong to no day, so they are in no total. */
  undated_rows: { count: number; latest: number[] };
};

export type SaleInputs = {
  workbook: OwnerWorkbook; records: CompareRecords; agents: CatalogName[]; merchants: CatalogName[];
};
type Lookup = { leadId?: string; jobNo: string | null };

const words = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");
const distinct = (values: Array<string | undefined>) => [...new Set(values.map((v) => v?.trim() ?? "").filter(Boolean))];
const listed = (values: string[]) => values.map((v) => `"${v}"`).join(" and ");
/** Any one token with a digit, as the booking form accepts. The cell also holds words like "n/a", which must not stop the job number from finding the lead. */
const readableLeadId = (v: string) => /^(?=.*\d)\S{6,}$/.test(v);

/** The rule the booking itself applies: one active entry by name or alias. */
function catalogName(typed: string, catalog: CatalogName[]): { name: string } | { problem: "unknown" | "inactive" } {
  const n = normalizeAgentName(typed);
  const hits = catalog.filter((c) => c.normalized_name === n || c.name_aliases?.includes(n));
  const active = hits.filter((c) => c.active);
  if (active.length === 1) return { name: active[0]!.name };
  return { problem: hits.length && !active.length ? "inactive" : "unknown" };
}

const DATA_ISSUES: Record<string, SaleNote> = {
  no_job_number: { code: "no_job_number", message: "The job number cell has no job number. What is it?" },
  two_job_numbers: { code: "two_job_numbers", message: "The job number cell has two numbers. Which one is right?" },
};
const TYPO: SaleNote = { code: "amount_looks_wrong", message: "An amount is $50,000 or more, which looks like a typing mistake. What should it be?" };

/** Reasons nobody can answer in a chat: the sale needs another fix, or is not a moving booking. */
function blockers(r: CompareResult, rows: OwnerBookedRow[]): SaleNote[] {
  const out: SaleNote[] = [];
  for (const f of r.flags) {
    if (f.kind !== "same_sale_other_job" || f.detail === "same_customer_other_job") continue;
    out.push(f.detail === "job_holds_other_sale"
      ? { code: "job_number_taken", message: `Vantage uses this job number for a different customer's sale. Fix job ${f.other_job} in Admin first.` }
      : { code: "already_under_other_job", message: `Vantage already has this sale under job ${f.other_job}. Change that booking's job number in Admin instead.` });
  }
  if (r.attached.auto.length) out.push({ code: "auto_deal", message: "This job is on Auto Deals, so it is not a moving booking." });
  if (rows.some(markedRefunded) || splitRefunds(r.attached.refunds, r.attached.qa, r.owner?.deposit).bookingRefunds.length) {
    out.push({ code: "refunded", message: "The sheet shows a refund. It needs a booking and a refund, which are recorded in Admin." });
  }
  return out;
}

function openSale(r: CompareResult, rows: OwnerBookedRow[], ctx: {
  agents: CatalogName[]; merchants: CatalogName[]; sourceLabel: (label: string) => string | null;
  /** The parser reads a bad amount as 0, which another row's amount can hide. */
  unreadable: (row: number, column: "Deposit Amount" | "Binder Amount") => boolean;
}): { sale: OpenSale; lookup: Lookup | null } {
  const owner = r.owner!;
  // A correction replaces the rows above it: their merchant, agent, amounts and LID no longer count.
  const used = owner.shape === "same_day_correction" ? rows.slice(-1) : rows;
  const reasons = blockers(r, rows);
  const status = reasons.length ? "do_not_file" as const : null;
  const ask = (code: string, message: string) => { if (!status) reasons.push({ code, message }); };
  const notes: SaleNote[] = [];

  for (const f of r.flags) {
    if (f.kind === "owner_data_issue") {
      const issue = DATA_ISSUES[f.detail] ?? TYPO;
      ask(issue.code, issue.message);
    }
    if (f.detail === "same_customer_other_job") ask("same_customer_other_job", `The same customer is booked on job ${f.other_job}. Is this a second sale?`);
  }
  if (owner.shape === "extra_payment_rows") ask("several_payments", `The sheet has several payments for this job. The first is $${owner.first_deposit}. Is that the deposit to file?`);
  if (owner.shape === "mixed_multi_row") ask("mixed_rows", "The sheet's rows for this job don't agree. Which agents and amounts are right?");
  if (!owner.customer) ask("no_customer", "The customer name is blank. Who is it?");
  if (!(owner.deposit > 0) || used.some((row) => ctx.unreadable(row.row, "Deposit Amount"))) ask("no_deposit", "The deposit is blank or can't be read. What is it?");
  if (!(owner.binder > 0) || used.some((row) => ctx.unreadable(row.row, "Binder Amount"))) ask("no_binder", "The binder is blank or can't be read. What is it?");

  const typedAgents = distinct(owner.agents);
  if (used.some((row) => !row.agent.trim())) ask("no_agent", typedAgents.length ? "One of the sheet's rows has no agent. Who shares the credit?" : "The agent is blank. Who sold it?");
  const agents = typedAgents.map((typed) => {
    const found = catalogName(typed, ctx.agents);
    if ("name" in found) return found.name;
    ask(`agent_${found.problem}`, found.problem === "inactive" ? `"${typed}" is a former agent in Vantage. Who gets the credit?` : `"${typed}" isn't an agent in Vantage. Who is it?`);
    return typed;
  });
  if (new Set(agents).size < agents.length) ask("same_agent_twice", `${listed(typedAgents)} are the same agent in Vantage. Is this one sale by one agent?`);

  const typedMerchants = distinct(used.map((row) => row.merchant));
  let merchant: string | null = null;
  if (typedMerchants.length !== 1) {
    ask(typedMerchants.length ? "several_merchants" : "no_merchant", typedMerchants.length ? `The sheet has ${listed(typedMerchants)} as the merchant. Which one?` : "The merchant is blank. Which one was it?");
  } else {
    const typed = typedMerchants[0]!;
    const found = catalogName(OWNER_MERCHANT_NAMES[words(typed)] ?? typed, ctx.merchants);
    if ("name" in found) merchant = found.name;
    else ask(`merchant_${found.problem}`, `"${typed}" isn't an active merchant in Vantage. Which one is it?`);
  }

  // Granot picks the source and we print our own label (D7). An unknown source never holds a sale back.
  const kind = words(owner.source) === "referral" ? "referral" as const : "standard" as const;
  const typedSource = r.granot?.source ?? owner.source;
  const source = kind === "referral" ? "Referral" : typedSource ? ctx.sourceLabel(typedSource) : null;
  if (!source) notes.push({ code: "no_source", message: typedSource ? `The source "${typedSource}" isn't one of ours, so it would not be saved.` : "The sheet has no source." });
  if (owner.binder > owner.deposit) notes.push({ code: "binder_over_deposit", message: "The binder is larger than the deposit." });
  if (owner.shape === "split_two_agents") {
    const shares = rows.map((row) => row.binder);
    if (Math.abs(Math.max(...shares) - Math.min(...shares)) > 0.011) {
      notes.push({ code: "uneven_split", message: "The agents' binders differ on the sheet. Vantage splits the binder evenly." });
    }
  }

  const job = r.job && !reasons.some((x) => x.code in DATA_ISSUES) ? cleanJob(r.job) : null;
  const leadId = distinct(used.map((row) => row.lid)).filter(readableLeadId);
  const sale: OpenSale = {
    sale_id: r.key, status: status ?? (reasons.length ? "needs_answer" : "ready"), kind,
    job_no: job, customer_name: owner.customer, book_date: owner.book_date, agents,
    binder_amount: owner.binder, deposit_amount: owner.shape === "extra_payment_rows" ? owner.first_deposit : owner.deposit,
    merchant, source, reasons, notes, lead: null, owner_rows: owner.rows,
  };
  if (status) return { sale, lookup: null };
  if (kind === "referral") return { sale: { ...sale, lead: { would_link: null, reason: "referral", suggestions: [] } }, lookup: null };
  return { sale, lookup: { jobNo: job, ...(leadId.length === 1 ? { leadId: leadId[0] } : {}) } };
}

/** Pure: which sales fall in the range, their status, and what to look up for each open one. */
export function planSalesToFinalize(input: SaleInputs, range: { from: string; to: string }) {
  const { vantage, granot, sourceKey, agentKey } = buildCompareInputs(input.records);
  const results = classifyBookingCompare({ owner: input.workbook.rows, vantage, granot }, { ...COMPARE_WINDOW, sourceKey, agentKey });
  const inRange = (date: string | undefined) => Boolean(date && date >= range.from && date <= range.to);
  const rowAt = new Map(input.workbook.rows.booked.map((row) => [row.row, row]));
  const withLead = new Set(input.records.bookings.filter((b) => b.lead_ref).map((b) => String(b._id)));
  const unreadable = new Set(input.workbook.issues.filter((i) => i.tab === "Booked Deals" && i.reason === "unreadable_amount").map((i) => `${i.row}:${i.column}`));
  const ctx = {
    unreadable: (row: number, column: string) => unreadable.has(`${row}:${column}`),
    agents: input.agents, merchants: input.merchants,
    sourceLabel: (label: string) => {
      const key = sourceKey(label);
      return input.records.granularities.find((g) => g.granularity_key === key)?.crm_label ?? null;
    },
  };
  const filed: FiledSale[] = [];
  const open: Array<{ sale: OpenSale; lookup: Lookup | null }> = [];
  for (const r of results) {
    if (!r.owner || !inRange(r.owner.book_date)) continue;
    const booking = r.vantage;
    if (booking && r.matched_by !== "same_sale") {
      filed.push({
        sale_id: r.key, status: "filed", job_no: booking.job_no?.trim() || null, customer_name: r.owner.customer || booking.customer,
        book_date: r.owner.book_date, deposit_amount: booking.deposit, booking_id: booking.id, has_lead: withLead.has(booking.id),
        cancelled: Boolean(booking.cancellation), differences: [...new Set(r.flags.filter((f) => f.severity !== "info").map((f) => f.kind))],
      });
    } else open.push(openSale(r, r.owner.rows.flatMap((n) => rowAt.get(n) ?? []), ctx));
  }
  const undated = input.workbook.issues.filter((i) => i.tab === "Booked Deals" && i.reason === "unreadable_date").map((i) => i.row);
  return {
    filed, open,
    granot_only: results.flatMap((r) => (r.status === "granot_only" && r.granot && inRange(r.granot.book_date)
      ? [{ job_no: r.granot.job_no, customer_name: r.granot.customer ?? null, source: r.granot.source ?? null, opened_on: r.granot.book_date! }] : [])),
    undated_rows: { count: undated.length, latest: undated.slice(-5) },
  };
}

async function lookUpLead(lookup: Lookup, find: typeof findBookingLeads): Promise<SaleLead> {
  try {
    const choice = chooseBookingLead(await find(lookup), Boolean(lookup.leadId));
    return { would_link: choice.lead ? summarizeLead(choice.lead) : null, reason: choice.reason, suggestions: choice.suggestions.map(summarizeLead) };
  } catch (error) {
    logger.warn({ msg: "sales_to_finalize.lead_lookup_failed", err: error });
    return { would_link: null, reason: "matching_unavailable", suggestions: [] };
  }
}

export type SalesToFinalizeDeps = {
  state?: Pick<CompareStateStore, "switches">;
  sheetId?: () => string | undefined;
  load?: (sheetId: string) => Promise<SaleInputs>;
  findLeads?: typeof findBookingLeads;
  now?: () => Date;
};

async function loadSaleInputs(sheetId: string): Promise<SaleInputs> {
  const [workbook, records, agents, merchants] = await Promise.all([
    readOwnerWorkbook(sheetId), loadCompareRecords(),
    listRegistryAgents({ includeInactive: true }), listRegistryMerchants({ includeInactive: true }),
  ]);
  return { workbook, records, agents, merchants };
}

export async function readSalesToFinalize(
  db: Db,
  range: { from: string; to: string },
  deps: SalesToFinalizeDeps = {},
): Promise<{ status: "disabled" | "not_connected" } | { status: "ok"; data: SalesToFinalize }> {
  if (!(await (deps.state ?? mongoCompareStateStore(db)).switches()).run) return { status: "disabled" };
  const sheetId = (deps.sheetId ?? getOwnerBookedDealsSheetId)();
  if (!sheetId) return { status: "not_connected" };
  const readAt = (deps.now ?? (() => new Date()))();
  const plan = planSalesToFinalize(await (deps.load ?? loadSaleInputs)(sheetId), range);

  const open: OpenSale[] = [];
  for (let i = 0; i < plan.open.length; i += LEAD_LOOKUPS_AT_ONCE) {
    open.push(...await Promise.all(plan.open.slice(i, i + LEAD_LOOKUPS_AT_ONCE).map(async ({ sale, lookup }) =>
      (lookup ? { ...sale, lead: await lookUpLead(lookup, deps.findLeads ?? findBookingLeads) } : sale))));
  }
  const count = (status: OpenSale["status"]) => open.filter((sale) => sale.status === status).length;
  return {
    status: "ok",
    data: {
      ...range, sheet_read_at: readAt.toISOString(),
      totals: { on_sheet: plan.filed.length + open.length, filed: plan.filed.length, ready: count("ready"), needs_answer: count("needs_answer"), do_not_file: count("do_not_file") },
      open, filed: plan.filed, granot_only: plan.granot_only, undated_rows: plan.undated_rows,
    },
  };
}
