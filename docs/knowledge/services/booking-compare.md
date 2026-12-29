---
type: Service
title: "Booking Compare (`bookingCompare/`)"
description: Daily, read-only comparison of the Owner's booking workbook, Vantage bookings and Granot job facts. One classifier labels every difference per job; the result is one GCS object, one Mongo state document and one `booking_conflicts` document per disagreement.
tags: [booking, owner-workbook, compare]
status: draft
stale_after: 2027-01-31
resource: src/services/bookingCompare/
applies_to:
  - src/services/bookingCompare/**
  - src/routes/booking-compare-admin.routes.ts
  - src/routes/booking-compare-cron.routes.ts
  - ops/booking-compare/cli.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/bookingCompare/classify.ts
  - id: owner-workbook
    resource: docs/knowledge/lead-lifecycle/owner-booking-workbook.md
    title: The Owner's booking workbook
---

# Booking Compare

Bookings restructure **B7a, B7b, B8a and B8b** (December 2026). Compare finds every disagreement between the Owner's
"Booked Deal Form (Responses)" workbook, Vantage's bookings and cancellations, and Granot. Admin's
**Bookings → Conflicts** (Owner only) turns its results into actionable rows. How bookings get in: the
[booking intake overview](../lead-lifecycle/booking-intake.md).

## The run (B7b)

`runBookingCompare(db, trigger)` in `run.ts` reads the three sides, classifies them and stores the result. It
never writes a booking, a cancellation or the Owner's sheet.

| Step | Where | Notes |
|---|---|---|
| Owner workbook | `ownerWorkbook.ts` | Own Sheets client with the `spreadsheets.readonly` scope; one `values.batchGet` over Booked Deals, QA Deals, Auto Deals and Refunds. Columns are found by header name. A missing tab or column fails the run and names it. A cell that is not a date or an amount is listed in `owner_cell_issues` (tab, row, column; never the value). |
| Vantage and Granot | `loadInputs.ts` | Every booking and cancellation. Granot facts come from active record links (source), booking cases (`booked` or `released`, from the latest evidence; Priority 5 alone has no status) and open release cases (`released`). Granot's book date is not stored, so an **open** case's opening day stands in; resolved cases carry none and never raise `granot_only`. |
| Labels | `buildCompareInputs` | Source labels map to `granularity_key` (our `crm_label`, then active `sheet_lead_source` mappings, then owner labels and aliases). Agent names map to the agent catalog. A label two entries share maps to neither. |
| Result | GCS namespace `booking-compare` | `compare/booking/v1/<db>/<day>/<sha256>.json.gz`, sealed at birth, deleted by the bucket after 30 days. Holds customer names: private bucket only. |
| State | `booking_compare_state` | **One overwritten document** (`_id: "latest"`): the last attempt, the lease, and the last good result (inputs, counts, locator). A failed run keeps the last good result. |

- **Schedule:** `/api/cron/booking-compare` daily at 11:15 UTC (06:15 New York in winter).
- **Owner API:** `GET /api/v1/admin/booking-compare` (switch, last attempt, last result) and
  `POST /api/v1/admin/booking-compare/runs` (Refresh). Refusals: 409 `disabled`, `lease_held` or
  `not_connected`; 429 `too_soon`. A workbook problem answers 502 with its code.
- **Limits:** one run at a time (15-minute lease) and one start per 2 minutes, whoever asks.
- **Switch:** `booking_compare_control` `{ _id: "run", enabled_at }` in Mongo. **On in production since 2026-12-21**; without it nothing runs.
- **Window:** sales from 2026-04-30; before 2026-09-01 an Owner-only sale is a `gap` (`COMPARE_WINDOW`).

### Turning it on

Done in production on 2026-12-21. For another database, or after a `disable`:

1. Set `OWNER_BOOKED_DEALS_SHEET_ID` in Vercel (see [environment.md](../environment.md)). Unset means "not connected", not an error.
2. `pnpm compare:booking install --target=vantagemovers` adds the 30-day bucket rule. This is a bucket change: Owner approval.
3. `pnpm compare:booking enable --target=vantagemovers`. It refuses without the bucket rule.

`status` and `dry-run` only read. `dry-run --sheet=<id>` prints counts for any readable copy; `--out=<file>` saves
the rows, with customer names, to a local file that must stay out of every repository.

## Conflicts (B8a)

After storing its result, a run turns the differences into `booking_conflicts`: **one document per (job, kind)**,
about 220 in all, overwritten in place. `conflicts.ts` is the pure half (derive and plan), `conflictStore.ts` reads
and writes. Nothing here changes a booking, a lead or a sheet.

- **Switch:** `conflicts_enabled_at` on `booking_compare_control` (`pnpm compare:booking enable-conflicts` /
  `disable-conflicts`). **On in production since 2026-12-22 (UTC).** Without it a run only stores its result.
- **What becomes a conflict:** every flag, except a book date 1 to 3 days apart. `owner_only` folds into
  `same_sale_other_job`, and `vantage_only` into `auto_sale`, so one disagreement shows once with the larger
  severity and amount.
- **Each document holds** the three sides ready for one table row (no phone numbers), `details`, `severity`,
  `amount_at_stake`, a `suggested_fix { action, label, payload }` that prefills an existing workflow, the
  `fingerprint`, and the last 5 `transitions`.
- **No suggested fix** when the answer isn't ours to give: a partial refund, an Owner-sheet source difference, the
  same customer on another job, an Owner-only job on Auto Deals, or several payments (the deposit is the first payment, and the rest waits for B9).

| State | Meaning | Leaves it when |
|---|---|---|
| `open` | Nobody has decided | A run no longer finds it (`resolved`), or the Owner keeps it as is (`dismissed`) |
| `dismissed` | "Keep as is" for exactly these facts | That kind's facts change (`open` again), or the sides agree (`resolved`) |
| `resolved` | The sides agree now | The difference returns: `dismissed` if the Owner already kept those same facts, otherwise `open` |

The fingerprint covers only the facts of its own kind, never sheet row numbers, so fixing a job's agent does not reopen a
dismissed source difference. A run and an Owner's click never overwrite each other: replacements are guarded by
`revision`, and a skipped document is picked up by the next run. If the pass fails, the run fails and can be repeated.

**Owner API:** `GET /api/v1/admin/booking-conflicts?state=open|dismissed|resolved` (open: worst first; the others: newest
200) with counts by kind and the money at stake, each job counted once. `POST /api/v1/admin/booking-conflicts/:id/decision`
with `{ action: "keep_as_is" | "undo_keep_as_is", fingerprint, note? }`; 409 `stale` returns the current document when the
facts moved. A fixed booking leaves the list at the next run (daily, or Refresh).

## Sales to finalize

`GET /api/v1/admin/booking-sales-to-finalize?from=YYYY-MM-DD&to=YYYY-MM-DD` (1 to 7 days) answers "what can we finalize
for yesterday?" in ChatGPT, Codex and Claude through the MCP tool `list_sales_to_finalize`. `salesToFinalize.ts` reads the
Owner's sheet live, so it does not wait for the daily run, and it writes nothing.

| Status | Rule |
|---|---|
| `filed` | A booking holds the job. `differences` lists the Compare kinds that still disagree |
| `ready` | Job number, customer, book date, active agent(s), binder, deposit and an active merchant are all known |
| `needs_answer` | Something is blank, unreadable, unknown or contradictory. `reasons` holds one question for each |
| `do_not_file` | The same sale is under another job, the job number holds someone else's sale, it is on Auto Deals, or it was refunded |

- **`totals` always adds up:** `on_sheet` = filed + ready + needs_answer + do_not_file, one per job on its first book date.
- **A missing lead never holds a sale back.** `lead` comes from `bookingLeadLookup.ts`, the rule the booking form applies, with the
  sheet's LID as the lead ID when it has one.
- **The Merchant and LID columns are optional.** If one is renamed, Compare keeps running and the sale asks for a merchant.
- **Access:** the plain API key (the MCP signs the Owner in itself), or a signed Owner from the dashboard. Scoped keys are refused.
- **409** `disabled` or `not_connected`, like Refresh. A workbook problem answers 502.
- **Check it from a terminal:** `pnpm compare:booking sales --target=<database> --from=<day>` prints counts only.

## Record comparison

`GET /api/v1/admin/booking-record-comparison?job_no=P5550001` (or `from` and `to`, 1 to 7 days) puts one sale side by side
across the four places that record it. `recordComparison.ts` writes nothing, and the MCP tool `compare_booking_records` reads it.

| Record | Read from |
|---|---|
| Owner's sheet | Booked Deals, QA Deals, Auto Deals and Refunds, live |
| Vantage | Mongo bookings and cancellations |
| Master Booked, Master Leads | [`verifyFields.ts`](../../../src/services/googleSheets/verifyFields.ts): the booking's row and every linked lead and cancellation row |
| Granot | The saved job facts Compare uses, not live Granot |

- **`verdict`:** `all_agree`, `differences`, `not_in_vantage` or `not_on_owner_sheet`. Small `info` differences don't change it.
- **A Master sheet that could not be read is `Unavailable`,** which counts as a difference, never as agreement.
- **`verifyFields` also checks the binder and deposit** on Master Booked, so Admin's "Check the sheets" does too.
- It does not cover sales before `covered_from` (2026-04-30). Access and refusals are the same as Sales to finalize.
- `pnpm compare:booking records --target=<database> --from=<day>` prints counts only.

**After a save,** `GET /api/v1/admin/record-sheet-check?entity_model=BookedLead&id=...` runs the same `verifyFields` check for one
lead, booking or cancellation and its links. Same access. The MCP tool `check_saved_record` reads it.

## The classifier (B7a)

`classifyBookingCompare({ owner, vantage, granot }, { from, currentFrom })` is a **pure function**.
It has no Mongo, Sheets, GCS or clock access. The run loads and normalizes the inputs
(ISO `YYYY-MM-DD` dates, numbers) and stores the result.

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

The run: `ownerWorkbook.test.ts` (header parsing and refusals), `loadInputs.test.ts` (records to inputs),
`run.test.ts` (switches, lease, rate limit, sealed result, failure keeps the last result),
`conflicts.test.ts` (derive, fingerprint and state rules), `conflictStore.replica.test.ts` (real MongoDB) and
`src/routes/booking-compare.routes.test.ts`. Sales to finalize: `salesToFinalize.test.ts` (statuses, totals, lead rules). Record comparison: `recordComparison.test.ts`. A read-only production dry run on Dec 21 took 8 seconds.

## Next

- **B9:** payment ledgers (`payments[]`, `total_paid`), which settle the extra-payment, partial-refund and QA-refund conflicts.
