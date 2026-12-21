---
okf_version: "0.2"
type: Reference
title: The Owner's booking workbook (Booked Deal Form Responses)
description: The Owner's hand-made booking sheet, outside Vantage. What it holds, which copies exist, how it differs from Master Booked, and how to cross-check it against Mongo, Master Leads and Master Booked.
tags: [lead-lifecycle, owner-workbook, booked-deals, qa-deals, auto-deals, refunds, compare, bookings, cancellations, reconciliation]
status: current
stale_after: 2027-03-31
resource: docs/knowledge/lead-lifecycle/
owners: [team:main-server, team:vantage-admin]
---

# The Owner's booking workbook

## What it is

The Owner keeps his own booking record in a Google Sheet called **Booked Deal Form (Responses)**. Reps fill in a Google Form after each sale, and the form appends a row. It is **not** written by Vantage, and Vantage does not read it automatically.

This sheet is the Owner's source of truth for sales, deposits and refunds. His own analytics dashboard is built on it, plus Master Leads and Master Booked. When Vantage disagrees with it, assume Vantage is missing data until proven otherwise.

| Copy | Spreadsheet ID | Use |
|---|---|---|
| Owner's original (live) | `1cC--EN61jbPDeecZ8P0G6wtf36wnN2coP2OCUjEuaVE` | The Owner's working sheet. Not yet shared with the Sheets service account. |
| jbell's shared copy | `1cWYxRiYcJWHlavotxCg6_0fPie-Af4gBoiTCtttR6jc` | A copy shared with jbell, used for cross-checking. |
| jbell's second copy | `1jjqfDB6SYU9PqE_e1Cbj-BVcts6WwtyaAkJ9aiSQeDY` | Readable by the Sheets service account. Used by the December 2026 backfills and the [Booking Compare](../services/booking-compare.md) dry runs, until the original is shared. |
| Dated snapshot (Dec 20, 2026) | `1Wp7TUUV7…` | "NEWEST COPY Dec 20". Read by the service account for the To Finish and refunds work. |

Read any copy **read-only** (`spreadsheets.readonly`). Never write to it and never change its columns.

## Tabs (most important first)

| Tab | One row per | Key columns |
|---|---|---|
| **Booked Deals** | a sale the rep reported through the form | Timestamp, Agent, Book Date, `Job Number:`, Customer Name, Binder Amount, Deposit Amount, Merchant, Source |
| **QA Deals** | a QA-reported sale (a separate ledger, matched by job) | same shape as Booked Deals |
| **Auto Deals** | an auto-transport sale (`AT` jobs) | same shape |
| **Refunds** | a refund, void or chargeback request | `Job Number:`, Customer Name, Status (free text), Refund Request Date, amount |
| Chargeback Sheet | a chargeback case | Status: New, submitted, Won, Lost, Prearbitration |

Example (two Booked Deals rows, December 18, 2026): `P5569167 Dawn Meluso $534.06 / $789.00 10best Inbounds` and `P5569166 Dawn Meluso $757.14 / $1,002.00 Referral`. Same customer, consecutive Granot jobs, **two separate sales**: one credited to a source company, one a Referral.

## How it differs from Vantage

- **Master Booked → Booked Deals** is written by Vantage from Mongo `BookedLead` (see [reporting-and-sheets.md](reporting-and-sheets.md)). The Owner's **Booked Deals** tab is a different sheet with the same tab name. Say "the Owner's Booked Deals" or "Master Booked" to avoid confusion.
- The Owner records refunds on his Refunds tab, not through Vantage Cancellations. Mongo had only 14 cancellations on Dec 20, 2026 against hundreds of Owner refund rows.
- His job numbers may carry a `P` or `AT` prefix. Normalize before matching (strip the prefix, compare digits).
- One job can have several Owner rows (split deals, partial refunds). Sum per job.
- His Source column is what the source company is paid for. It can differ from the RingCentral line the Call came in on (for example the Call on the Top10 line, the Owner's row says 10best Inbounds).
- Vantage's data model is under-built compared with this sheet (no QA ledger, no Auto ledger, no chargebacks, refunds not modeled as cancellations). Fill the gaps from the sheet; don't bend the sheet to the model.

## Cross-checking (current practice)

1. Read the tabs with the service account (read-only).
2. Normalize jobs, sum Owner rows per job.
3. Match against Mongo `BookedLead` and `CancelledLead` by job, then by phone and customer name.
4. Classify: in both and equal; amount differs; Owner only (missing booking); Mongo only; refund without a cancellation.
5. Fix Vantage through the normal commands (Admin To Finish, the create-cancellation command), with the Owner's row as the evidence. Owner approval is given by jbell (see the Owner directives snapshot).

Past runs and files: workspace `VANTAGE-LEAD-BOOKING-LEDGER.md` and `outputs/to-finish-refunds-2026-12-20/`. A built-in **Compare** feature (Admin page or plugin/MCP tool) is planned; this document is its spec starting point.
