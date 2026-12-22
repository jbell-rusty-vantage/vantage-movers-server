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

The Owner keeps his own booking record in a Google Sheet called **Booked Deal Form (Responses)**. Reps fill in a Google Form after each sale, and the form appends a row. Vantage never writes to it. Since December 21, 2026, [Booking Compare](../services/booking-compare.md) reads a copy of it once a day, read-only, and the differences appear on Admin's **Bookings → Conflicts**.

This sheet is the Owner's source of truth for sales, deposits and refunds. His own analytics dashboard is built on it, plus Master Leads and Master Booked. When Vantage disagrees with it, assume Vantage is missing data until proven otherwise.

| Copy | Spreadsheet ID | Use |
|---|---|---|
| Owner's original (live) | `1cC--EN61jbPDeecZ8P0G6wtf36wnN2coP2OCUjEuaVE` | The Owner's working sheet. Not yet shared with the Sheets service account. |
| jbell's shared copy | `1cWYxRiYcJWHlavotxCg6_0fPie-Af4gBoiTCtttR6jc` | A copy shared with jbell, used for cross-checking. |
| jbell's second copy | `1jjqfDB6SYU9PqE_e1Cbj-BVcts6WwtyaAkJ9aiSQeDY` | Readable by the Sheets service account. Used by the December 2026 backfills and the first Compare run (December 21). The daily run reads whatever `OWNER_BOOKED_DEALS_SHEET_ID` names in Vercel; `pnpm compare:booking status` shows it. This is a copy, so a sale the Owner's sheet gained later shows as Vantage-only until the copy is refreshed or the original is shared. |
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

One customer can have two rows on consecutive Granot jobs that are **two separate sales**, even with different sources. Don't merge them by name.

## How it differs from Vantage

- **Master Booked → Booked Deals** is written by Vantage from Mongo `BookedLead` (see [reporting-and-sheets.md](reporting-and-sheets.md)). The Owner's **Booked Deals** tab is a different sheet with the same tab name. Say "the Owner's Booked Deals" or "Master Booked" to avoid confusion.
- The Owner records refunds on his Refunds tab, not through Vantage Cancellations. Nothing copies them over. Compare raises a `refund` conflict when Vantage has no matching cancellation.
- His job numbers may carry a `P` or `AT` prefix. Match on digits (`BookedLead.job_digits`).
- One job can have several Owner rows (split deals, partial refunds). Sum per job.
- **Source is the exception to "the sheet wins":** Granot's source is the expected one (jbell acting as Owner, December 20), and we print our own label for it.
- His Source column is what the source company is paid for. It can differ from the RingCentral line the Call came in on (for example the Call on the Top10 line, the Owner's row says 10best Inbounds).
- Vantage's data model is under-built compared with this sheet (no QA ledger, no Auto ledger, no chargebacks, one deposit per booking). A refund is a cancellation with `kind: "refund"`. Fill the gaps from the sheet; don't bend the sheet to the model.

## Cross-checking

Start at **Bookings → Conflicts**: the daily run already does the steps below for sales from April 30, 2026. To check something it doesn't cover:

1. Read the tabs with the service account (read-only).
2. Normalize jobs, sum Owner rows per job.
3. Match against Mongo `BookedLead` and `CancelledLead` by job, then by phone and customer name.
4. Classify: in both and equal; amount differs; Owner only (missing booking); Mongo only; refund without a cancellation.
5. Fix Vantage through the normal commands (Conflicts, To finish, Book lead, Record cancellation), with the Owner's row as the evidence. [Which one to use](booking-intake.md). Owner approval is given by jbell (see the Owner directives snapshot).

Past runs and files: workspace `VANTAGE-LEAD-BOOKING-LEDGER.md` and `outputs/to-finish-refunds-2026-12-20/`.
