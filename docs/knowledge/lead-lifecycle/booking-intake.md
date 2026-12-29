---
okf_version: "0.2"
type: Reference
title: Booking intake overview
description: How a booking gets into Vantage and what is waiting on whom. The entry paths and what each one writes, which To finish cases open and how they close, job identity, booking source, editing and cancelling without a lead, and decisions D1 to D8 with what is built.
tags: [lead-lifecycle, booking-intake, booking, to-finish, referral, leadless, booking-source, job-digits, owner-backfill, granot-lifecycle, compare]
status: current
stale_after: 2027-02-28
resource: docs/knowledge/lead-lifecycle/
applies_to:
  - src/services/bookings/**
  - src/services/granotLifecycle/bookingReconciliation.ts
  - src/services/granotLifecycle/bookingConfirmation.ts
  - src/services/granotLifecycle/bookingOwnerCommands.ts
  - src/services/granotLifecycle/referralBooking.ts
  - src/services/granotLifecycle/connectLead.ts
  - src/services/employeeBookings/**
  - src/services/cancellations/**
  - src/models/BookedLead.ts
  - src/models/CancelledLead.ts
  - ops/owner-bookings-backfill/**
owners: [team:main-server, team:vantage-admin]
sources:
  - id: model
    resource: src/models/BookedLead.ts
  - id: cases
    resource: src/services/granotLifecycle/bookingReconciliation.ts
---

# How a booking gets in, and what is waiting on whom

A booking is one document in Mongo `booked_leads`. It is official only when a person or an approved tool files it. **Granot never creates a booking:** a Booked or Release event opens a case for the Owner to finish. Checked against the code at `90bf6530` (December 21, 2026). Production facts carry their date.

## The ways in

| Way in | Who | What it writes |
| --- | --- | --- |
| **To finish** (Admin `/intakes`), from a Granot case | Owner | `confirmGranotBooking`: a booking with a lead, or a no-lead booking with no `booking_origin`. It stamps Granot's source, updates the job's Record Link and closes the case. [Rules](../granot-lifecycle/booking-reconciliation.md#owner-commands) |
| **To finish**, Referral case | Owner | `createReferralBooking`: `is_referral_booking`, source Referral, never a lead |
| **Book lead** (`/bookings/new`) with a lead | Owner, Admin | `POST /api/v1/booked-leads/from-source`, `booking_origin: owner_booking`. It refuses a lead that is booked, cancelled or a duplicate, and a job number already held. A Call Lead that doesn't match by job number is filed as a no-lead booking plus a pending lead case |
| **Book lead**, Leadless | Owner, Admin | `POST /api/v1/leadless-bookings`: `owner_booking`, no lead, plus a pending lead case |
| **Book lead**, Referral | Owner, Admin | `POST /api/v1/referral-bookings`: no lead, no case |
| **Precise Booking Form** (`/bookings/precise`) | Owner, Admin | `POST /api/v1/booked-leads/from-source` with `lead_type: "Auto"`: [always saves](../services/bookings.md#always-save-lead_type-auto), linked when it finds the lead, otherwise a no-lead booking with the reason. Until Admin ships that form it still uses the same three routes as Book lead |
| **Employee form** (`/employee-booking`) | Reps | `POST /api/v1/employee-booking-submissions`: `employee_booking`, linked on an exact job number, otherwise no lead plus a pending lead case. The page and its handlers answer 404 unless Admin's `EMPLOYEE_BOOKING_PUBLIC_ENABLED` is `true` (default `false`). [Employee bookings](../services/employee-bookings.md) |
| **Owner backfill** | An operator, per approved batch | `pnpm ops:owner-bookings-backfill`: past sales from the Owner's workbook, `owner_backfill` with `provenance`. No case. [Writer](../services/bookings.md#6-owner-backfill-backfillownerbooking) |

Reps report sales on the Owner's own Google Form, not in Vantage. That sheet is his [source of truth for sales and refunds](owner-booking-workbook.md).

## What is waiting on whom

| Queue | Waiting on | Where |
| --- | --- | --- |
| New bookings: `create_missing_booking`, `create_referral_booking` | Owner: file it, or [close it with No action](#to-finish-cases) | `/intakes`. The Bookings badge counts only these |
| Existing-booking reviews: `review_existing_booking` | Owner: usually No action | `/intakes?tab=existing` |
| Granot discrepancies (identity conflicts, Booked after a cancellation) | Owner | `/ingestion/granot/lifecycle/discrepancies` |
| Conflicts between Vantage, Granot and the Owner's sheet | Owner: fix it, or Keep as is | `/bookings/conflicts`. [Booking Compare](../services/booking-compare.md) |
| Pending lead cases (`BookingLeadReconciliationCase`) | Nobody in Admin: the workbench is closed. Connecting a lead resolves the case. A cron retries `no_match` and `matching_unavailable`; the rest need the Owner API | [Owner case actions](../services/employee-bookings.md#owner-case-actions) |

**Counts on December 21, 2026 (evening):** 6 open booking cases (3 to create, 2 to review, 1 with no suggested lead) and 1 discrepancy. Earlier that day there were 0 pending lead cases.

## To finish cases

**What opens one.** A Granot Booked or Release event with a job number: a webhook, or the browser extension. Priority 5 alone never does. **Granot turned its webhooks off on December 21, 2026 because of security issues it encountered**, so today only the extension opens cases, and a quiet To finish list does not mean there were no bookings. New sales come from the Owner's sheet: [status and what to use instead](../../operations/granot-ingress-code-map.md#webhooks-are-off-since-december-21-2026). The scheduled Estimates sweep (08:00, 11:00, 14:00, 17:00 and 20:00 New York) does use it. The sweep updates leads and never opens a booking case, but a late sweep can mean a lead has no job number yet and the case shows no match. [Collector](../services/granot-http-collector.md)

**Which kind.** No booking on the job gives a new-booking case. An active booking gives a review. A cancelled booking gives nothing on a Release and a discrepancy on a Booked. [Full table](../granot-lifecycle/booking-reconciliation.md#trigger-and-routing)

**What stays open.** A case never closes by itself, and its kind doesn't change after it opens. If the job was filed another way (Book lead, backfill), the case still says "new booking" until someone acts:

- Finishing it with the same lead and the same values as a Book lead booking closes it as `already_satisfied` (the job's Record Link must already point at that lead).
- Otherwise close it with **No action**.

A later Granot event on a closed job opens a new case with the next `sequence_number`.

**No action** closes the case and changes nothing else. Since December 21 (#298) it needs no live source policy, so old Referral cases and cases without a source can be closed. It still needs `GRANOT_LIFECYCLE_BOOKING_COMMANDS_ENABLED`, and `GRANOT_LIFECYCLE_REFERRAL_BOOKING_ENABLED` for a case without a source scope.

- Reasons (optional): `already_handled_elsewhere`, `granot_action_not_authoritative`, `wrong_customer_or_job`, `duplicate_granot_action`, `booking_still_valid`, `granot_change_only`, `insufficient_information`, `legacy_data`, `other`.
- **In Admin,** a review has a No action button. A new-booking or Referral case has **Close without a booking** in its ⋯ menu and in the finish sheet; it warns that Vantage has no booking and needs a reason.

**The saved lead.** A case can carry a suggested lead. Confirm with no lead chosen attaches it when the match is high confidence (`candidate_search.attaches_saved_lead`). Choosing No lead sends a customer name, which stops that. Once a case is more than 24 hours old, Change Lead stops looking for new identity matches but still lists the saved one (`saved_case_suggestion`).

**Form and Call from one customer.** When the rep booked the caller under a second Granot job, the original Form is credited, and the Owner must choose it. [Form–Call siblings](form-call-siblings.md)

**Existing-booking reviews are not retired in the code.** The 44 open ones were closed by hand on December 20, and 31 more on December 21. New ones still open. Replacing them with a read-only Granot view (`granot_jobs`, chunks B4 and B5) is approved but not built.

## Job identity

| Field | Meaning |
| --- | --- |
| `job_no` | As typed. `P` and other letter prefixes are kept |
| `normalized_job_no` | Uppercase, punctuation removed. Unique |
| `job_digits` | Digits only, so `P5556759` and `5556759` are one job. Unique, blank left out |
| `job_aliases` | Other job numbers for the same sale. Compare and the backfill plan read it; nothing writes it yet |
| `linked_job_nos` | The Form's own job on a Form–Call sibling booking |

- **Granot cases key on `normalized_job_no`.** `P5556759` and `5556759` find the same booking but open two cases. An import of Granot rows must send the prefix with the number.
- **Validation.** `booking_job_number_control` was set to `enforce` on November 21, 2026. It refuses only a missing job number, and never a Granot booking. Other odd values are recorded. [Rule](../services/bookings.md#job-number-validation-owner-rule-2026-11-20)

## Booking source

| Field | Use |
| --- | --- |
| `source` | The company slug (`tbm_leads`) on To finish, backfill and `owner_override` bookings; the lead's or entered label on Book lead bookings. Release checks, cancellations and analytics read it |
| `source_granularity` | The one spelling: our `crm_label` ("10best Inbounds") or "Referral", plus `basis` |

Master Booked's Source cell prints `source_granularity.label` first (`bookedLeadSourceCell`). **Granot picks the source and we print our own label.** The lead keeps its own company. (Any later edit of a lead-backed booking still recalculates the lead's stamped cost.)

| `basis` | Written by |
| --- | --- |
| `granot` | Finishing a Granot case; the December 21 stamp of older bookings |
| `referral` | Any Referral booking; the stamp |
| `owner_sheet` | Owner backfill |
| `owner_override` | The Owner's `source_granularity_label` on a booking update |
| `booking_input` | A no-lead booking filed with `source_granularity_label`; the stamp |
| `lead_origin` | The stamp only |
| `granot_snapshot`, `company_channel` | Nothing yet |

**A blank source is stored as `not_provided`, never as Main Site** (since December 29, 2026). Matching then ignores source, and connecting a lead later copies the lead's source label.

Book lead and the employee form don't write `source_granularity`. The cell then falls back to the entered label or the company's label.

## Changing a booking later

- **Edit:** `PATCH /api/v1/booked-leads/:id` works for lead, no-lead and Referral bookings since December 21 (#292). A Referral keeps its source. [Update rules](../services/bookings.md#update-updatebookedlead)
- **Customer name:** the same PATCH takes `customer_name`, and corrects the linked customer record too. The customer is found by phone, never by name alone.
- **Owner-only fields (#307):** `allow_former_agents` and `source_granularity_label`.
- **Cancel:** `POST /api/v1/cancelled-leads` works for all three kinds. `CancelledLead.kind` is `refund` or `cancellation`, and unset on older records. Any cancellation marks the whole booking cancelled, so a partial refund has no proper place yet (B9). [Cancellations](../services/cancelled-lead.md)
- **Connect a lead later:** the server accepts any active, non-referral booking without a lead, whichever form filed it (`isConnectableLeadlessBooking`). Connecting resolves the booking's pending lead case in the same transaction. For a booking from Vantage's own forms a source difference needs no typed reason. Without a search, the candidates read returns up to three `suggestions` (same job number or phone); they are optional and never link by themselves. Admin still hides the button for `owner_booking` and `employee_booking` until its own gate (`canConnectBookingToLead`) is widened.

## Decisions D1 to D8 (jbell acting as Owner, December 20, 2026)

| # | Decision | In the code |
| --- | --- | --- |
| D1 | `deposit_amount` is the first payment. Later ones go in `payments[]`, with `total_paid` | Not built (B9). Compare labels them `extra_payment` |
| D2 | A refunded past sale becomes a booking plus a refund | Built, and applied by the backfill |
| D3 | Add Zelle as a merchant | A catalog change. The one Zelle job was still held on December 21 |
| D4 | Leave name-only lead matches unlinked | Built: the backfill links no lead and lists strong candidates |
| D5 | Re-tag the Auto sale held as a booking; don't delete it | Not built (B9) |
| D6 | An exact job match passes a Granot source conflict and records it | Not built: a conflict still becomes a discrepancy |
| D7 | A new booking's company follows Granot | Built for To finish. Book lead uses the lead's source |
| D8 | Close the undone Release cases and leave their bookings | Done December 21 |

**Backfill result (December 21, 2026):** 403 bookings and 32 refunds from the Owner's sheet, for sales from April 30. Partial refunds, extra payments and same-customer jobs were held for a decision.

The plan, the run history and the open questions are in the workspace root, outside this repository: `VANTAGE-BOOKINGS-RESTRUCTURE-PROPOSAL.md` and `VANTAGE-LEAD-BOOKING-LEDGER.md`.

## Find it from the terminal

```sh
pnpm okf:query --type Reference --tag booking-intake
rg -n 'classifyBookingReconciliation|resolveConfirmAttachment|applyNoAction|bookingJobDigits|bookedLeadSourceCell' src
```
