---
type: Service
title: "Booking Compare (`bookingCompare/`)"
description: Pure classifier that matches the Owner's booking workbook, Vantage bookings and Granot job facts per job and labels every difference.
tags: [booking, owner-workbook, compare]
status: draft
stale_after: 2027-01-31
resource: src/services/bookingCompare/classify.ts
applies_to:
  - src/services/bookingCompare/classify.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/bookingCompare/classify.ts
  - id: owner-workbook
    resource: docs/knowledge/lead-lifecycle/owner-booking-workbook.md
    title: The Owner's booking workbook
---

# Booking Compare

Bookings restructure **B7a** (December 2026). Compare finds every disagreement between the Owner's
"Booked Deal Form (Responses)" workbook, Vantage's bookings and cancellations, and Granot. The
Conflicts tab (B8) turns its results into actionable rows.

## What exists now

`classifyBookingCompare({ owner, vantage, granot }, { from, currentFrom })` is a **pure function**.
It has no Mongo, Sheets, GCS or clock access. The caller loads and normalizes the inputs
(ISO `YYYY-MM-DD` dates, numbers) and stores the result. Nothing calls it yet.

- **Owner input:** Booked Deals, QA Deals, Auto Deals and Refunds rows (`OwnerWorkbookRows`).
- **Vantage input:** bookings with job, aliases, money, agents (primary first), the printed source
  label and the cancellation, if any (`VantageBooking`).
- **Granot input:** job facts: status, book date, source label, rep, customer, phone (`GranotJob`).
- **Options:** `from` (out-of-scope cutoff), `currentFrom` (before it, an Owner-only sale is a backfill
  "gap"; from it on, a missing booking), and optional `sourceKey` / `agentKey` resolvers. The defaults
  compare lowercased labels; the run maps labels to registry granularities and catalog agents.

## Matching

1. Job digits (`P5559342` = `5559342`). Owner job cells holding a name or two different numbers become
   `owner_data_issue` rows; one Owner row of $50,000 or more is left out of sums as a typo (a job with
   nothing else is itself an `owner_data_issue`).
2. A booking's `job_aliases`.
3. **The same sale on another job:** an unmatched Owner sale and a booking with the same book date and
   deposit, plus a shared name word (3+ letters) or the same phone (from Granot's row for the Owner's
   job; Owner rows have no phone). If that booking sits on a job whose Owner sale is someone else, both
   rows are flagged (`vantage_on_job_held_by_other_sale` / `job_holds_other_sale`).
4. The backfill planner's weaker check: an Owner-only sale whose customer is booked on another job
   within 45 days (`same_customer_other_job`).

Owner rows per job are summed by shape: identical duplicates count once, a same-day correction uses
the latest row, later rows from the same agent are extra payments, and two agents are a split.

## Kinds and expected values

Every result has `flags` (kind, detail, severity `money` / `check` / `info`, `amount_at_stake`,
`expected`), a `status` (the first raised kind in the order below), the three sides and the attached
QA / Auto / Refund rows.

| Kind | Details | Expected |
|---|---|---|
| `same_sale_other_job` | `vantage_on_other_job`, `vantage_job_missing`, `vantage_on_job_held_by_other_sale`, `job_holds_other_sale`, `same_customer_other_job` | Owner |
| `owner_only` | `gap` (before `currentFrom`), `missing` | Owner |
| `vantage_only` | `on_auto_deals`, `on_qa_deals`, `owner_row_before_window`, `nowhere_on_owner_sheet` | Owner |
| `money` | `cents` (info), `extra_payment`, `double`, `half`, `split`, `swapped`, `other` | Owner |
| `refund` | `partial`, `no_cancellation`, `cancelled_owner_not_refunded`, `amount`, `qa_refund` (info), `refund_without_sale` | Owner |
| `auto_sale` | `auto_deal_held_as_booking` | — |
| `source` | `vantage_differs_from_granot`, `owner_sheet_differs` (info), `owner_differs_no_granot` | Granot |
| `agent` | `primary_differs`, `allocation_differs` | Owner |
| `book_date` | `1_to_3_days` (info), `over_3_days` | Owner |
| `granot_status` / `granot_only` | Granot cancelled or released / booked only in Granot | Granot |
| `customer_name` | `no_shared_word` (info) | — |

Decisions built in: Granot is shadowed for the source; deposit = first payment, so later Owner rows
are `extra_payment` until a booking carries `total_paid` (B9), which then meets the Owner's sum. A refund
on a job with QA Deals is a QA refund when it fits within the QA charges and is not the deposit. A sale
from before the window that was refunded inside it is reported only when Vantage holds the booking.

## Proof

`src/services/bookingCompare/classify.test.ts` is one table-driven test whose cases mirror the
conflicts found in the Dec 20–21 cross-checks (synthetic names). On the Dec 20 local data the
classifier reproduced the cross-check: about 890 exact, 415 gap and 10 missing Owner-only jobs, and
every known same-sale, partial-refund and QA-refund case.

## Next

- **B7b:** read-only Owner workbook client (`OWNER_BOOKED_DEALS_SHEET_ID`), the run (daily cron and a
  rate-limited Refresh), the result in GCS and one `booking_compare_state` document.
- **B8:** the `conflicts` model, reconciliation pass and Admin Conflicts tab.
