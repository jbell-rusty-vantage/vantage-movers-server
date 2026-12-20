---
okf_version: "0.2"
type: Reference
title: Form–Call siblings and the second Granot job
description: One customer with a Form Lead and a Form Fill Call Lead (same phone, same Lead Source Company). How the pair is detected, how a booking on a second Granot job credits the original Form, how the Duplicate Calls row shows it, and why deposits and lead counts never double.
tags: [lead-lifecycle, form-call-sibling, form-fill, duplicate-calls, booking-intake, granot-lifecycle, form-lead, call-lead, sheet-sync]
status: current
stale_after: 2027-03-31
resource: docs/knowledge/lead-lifecycle/
applies_to:
  - src/services/leads/formCallPair.ts
  - src/services/granotLifecycle/callLeadFormSibling.ts
  - src/services/granotLifecycle/formCallPairBooking.ts
  - src/services/granotLifecycle/moveBookingToOriginalForm.ts
  - src/services/granotLifecycle/bookingConfirmation.ts
  - src/services/granotLifecycle/bookingReconciliation.ts
  - src/services/granotLifecycle/identity.ts
  - src/services/granotLifecycle/projections.ts
  - src/services/googleSheets/projections/callLeadRow.ts
  - src/models/BookedLead.ts
  - src/models/CallLead.ts
  - vantage-admin/components/intakes/form-call-pair-card.tsx
  - vantage-admin/components/leads/form-call-pair-box.tsx
owners: [team:main-server, team:vantage-admin]
sources:
  - id: owner
    resource: ../../../../VANTAGE-LEAD-BOOKING-PLAN.md
    title: Owner decisions (jbell acting as Owner), December 18–19, 2026
  - id: rule
    resource: src/services/leads/formCallPair.ts
  - id: booking
    resource: src/services/granotLifecycle/formCallPairBooking.ts
---

# Form–Call siblings and the second Granot job

**Owner rule (December 19, 2026):** when a customer submitted a website **Form** and also made a qualified **Call**, they are one customer with two origins. If the rep books the caller under a **second Granot job**, the **original Form is the lead that is booked**. There is **one sale**: one Booking, one deposit, one Booked Deals row.

Words used here:

| Word | Meaning |
|---|---|
| **Form–Call sibling pair** | A Form Lead and a Call Lead that the shared rule below calls the same customer. |
| **Form Fill Call** | The Call of a pair. It is on **Duplicate Calls** and is **not billable** ([duplicates-and-form-fill.md](duplicates-and-form-fill.md)). The source company is paid once, through the Form. |
| **Job A / job B** | Job A is the Form's Granot job. Job B is the second Granot record the rep opened for the caller and booked. |
| **Booked through the original Form** | The Call's `booked_via`: the Booking that credits its sibling Form. The Call never holds `booked`. |
| **Move to the original Form** | The Owner command that moves a Booking filed on the Call to the Form. |

## 1. The one shared rule: is this the same customer?

`formCallPairBlocker` in [`leads/formCallPair.ts`](../../../src/services/leads/formCallPair.ts) is the only definition. A Form and a Call are a pair when **all** of these hold:

1. The Form is not a duplicate and has no bad reason.
2. The Call is qualified (RingCentral admission), not a duplicate, and not `created_on_unmatched`.
3. Both share the same overarching **Lead Source Company** (`lead_source_company`), **not** the same channel granularity.
4. They share a normalized phone: the Form's current, ingested or Granot phone against the Call's current or ingested phone.
5. They were created within **45 days** of each other (`FORM_CALL_PAIR_WINDOW_DAYS`).

The rule is heuristic, by design. Different job numbers are allowed and reported (`jobs_differ`), never merged automatically. If more than one Form or Call qualifies (a shared family phone), nothing is shown or suggested.

## 2. Detection by the Granot automation

The Granot sibling pass runs after a Granot update lands on a Form, from the webhook and extension apply, the processor and the scheduled Estimates catch-up (`findFormsNeedingSiblingUpdate`). It lives in [`granotLifecycle/callLeadFormSibling.ts`](../../../src/services/granotLifecycle/callLeadFormSibling.ts).

| The Call | What the pass writes on the Call |
|---|---|
| holds the Form's job | the existing marker (`basis: job_no`), plus priority and receiver |
| has no job | the Form's job, priority and receiver, plus the marker (`basis: phone_source_company`) |
| **holds a different job B** (new December 19) | **only** the marker: `granot_form_sibling { form_lead_id, normalized_job_no: A, call_normalized_job_no: B, jobs_differ: true }`. Job B, priority and receiver are never overwritten. |

The marker keeps Outreach on the Form. `salesOutreach/subjects/eligibility.ts` excludes a Call with the marker (`form_lead_holds_job`), and a booked Form closes its subject.

## 3. Booking intake on job B (owner flow)

Granot sends Booked for job B. The booking case is scoped to the Call's channel. The case detail now carries **`form_call_pair`**, built by `projectCaseFormCallPair` in [`formCallPairBooking.ts`](../../../src/services/granotLifecycle/formCallPairBooking.ts). It is found from the Call holding job B, or the case's suggested Call.

**In Admin** (Bookings to finish → Finish booking), the subject is the **"Original Form · same customer"** card ([`form-call-pair-card.tsx`](../../../../vantage-admin/components/intakes/form-call-pair-card.tsx)):

- It shows the Form, both jobs and a **Second Granot job** badge.
- The Form is selected by default. **Use a different lead** and **No lead** stay available.
- No match reason is asked for: the pair is the evidence.

**On Confirm** (`confirmGranotBooking`):

| Case | Result |
|---|---|
| Owner selected the pair Form | One Booking. `job_no` = **B** (Granot's booked job, the one on the Owner's Form Responses row). `lead_ref` = **the Form**, `closing_call_ref` = the Call, `linked_job_nos = [A]`, `pair_resolution.via = confirm_booking`. The Form gets `booked`, `over_2000` and `over_4000`. The Call gets **`booked_via`** and never gets `booked`. |
| No selection, and the auto-attach target is the pair's Call | **Refused** (`VALIDATION_FAILED`, `selected_lead`). The Owner must choose the Form or the Call explicitly. |
| Owner explicitly selected the Call | Allowed. This is the escape hatch for a genuine second move by the same phone. |

**Source scope.** The global source check stays on. The only exception is narrow: a verified pair Form may be attached to the Call-channel case of its own Lead Source Company.

**Record Link.** Job B's Record Link keeps pointing at the **Call**, because Granot's job B record is the Call. The identity ladder treats a Booking's `closing_call_ref` as standing for its credited Form (`applyOwnerScope`, `applyBookingOwnerConflict` in `identity.ts`). A later Granot event on job B, such as a Release or an edit, therefore opens an ordinary review of that Booking instead of a job-number conflict.

**Job A guard.** If Granot later sends Booked or Release for the Form's job A, `bookingReconciliation.ts` finds the Booking through `linked_job_nos` (`findBookingCoveringLinkedJob`). It opens **review existing booking**, never a second sale.

## 4. Sale already filed on the Call: Move to the original Form

`POST /api/v1/admin/bookings/:bookingId/move-to-original-form` (Owner only, `Idempotency-Key`, body `{ expected_booking_revision, reason? }`) runs [`moveBookingToOriginalForm.ts`](../../../src/services/granotLifecycle/moveBookingToOriginalForm.ts).

1. It requires an uncancelled, non-referral Booking whose lead is a Call with exactly one eligible, unbooked pair Form.
2. It moves `lead_ref` to the Form and writes `closing_call_ref`, `linked_job_nos` and `pair_resolution.via = move_to_original_form`.
3. It sets the Form's `booked` and thresholds.
4. It clears the Call's `booked` and sets `booked_via`.
5. It writes three EntityChanges and queues the Booking chain and the Call row.

It is idempotent, and a second call returns `already_satisfied`. Admin offers it on the intake review and on both lead records (the **Form–Call pair** box, [`form-call-pair-box.tsx`](../../../../vantage-admin/components/leads/form-call-pair-box.tsx)). The backfill of past pairs (the C1 scan's 6 `pair_different_job` bookings) uses it **one Booking at a time, each approved by the Owner**.

## 5. Sheets: what each tab shows

No column changes on any tab.

| Tab | Row |
|---|---|
| Master Leads **Forms** | Booked = `booked`, OVER 2000, OVER 4000 and Booked Date from the Booking: the Owner's four booking columns. |
| Master Leads **Duplicate Calls** | Booked, Booked Date, Over 2000 and Over 4000 show the same values **through `booked_via`** (`callLeadToRow`). FormFill stays TRUE, and Job No stays job B. |
| Master Booked **Booked Deals** | **One** row. Job No = B, Mongo Lead ID = the Form. |

## 6. Why nothing is counted twice

- **Deposit and binder** live only on `BookedLead`, one per job. Every total (analytics summary, overview, Today, Daily Operations, rep metrics, the daily Owner report) sums Bookings, never leads.
- **Booked lead counts** read the lead's `booked` (Insights cohorts, live rep metrics, Outreach). Only the Form holds `booked`. `booked_via` is display-only and read by no count.
- **Duplicate Calls** is excluded from billing and from the Owner's lead counts. Its Booked cells mirror the Form's single sale.
- The replica proofs assert this: one Booking, one booked lead and unchanged deposit (`moveBookingToOriginalForm.replica.test.ts`, and the pair case in `bookingConfirmation.replica.test.ts`).

## 7. Not covered yet

- **Employee booking submission** and its rematch cron still use the shared-job Form preference only (`leadMatchEvaluator.ts`, `preferFormLeadForSharedJob`). They do not use the pair rule.
- **"Form update first" order.** The sibling pass copies job A onto a jobless Call, and job B's Booked then raises a job-number discrepancy instead of a case. The Owner files that Booking as No lead and connects the Form from Bookings (Connect lead). The Call keeps no `booked_via` in that order.
- **Desk alert** "this caller has a Form, work job A" (plan C6) is not built.
- **Cancelling a pair Booking** mirrors onto the credited Form. The Call row reads the cancellation through `booked_via`, but it is only re-delivered on the Call's next Sheet Sync job, not by the cancellation chain.

## Find it from the terminal

```sh
pnpm okf:query --type Reference --tag form-call-sibling
rg -n 'formCallPairBlocker|findBookingFormCallPair|markCallBookedViaForm|moveBookingToOriginalForm|booked_via|closing_call_ref|linked_job_nos' src
node --import tsx --test src/services/leads/formCallPair.test.ts src/services/granotLifecycle/callLeadFormSibling.test.ts
```

For the replica proofs, run `pnpm test:granot-lifecycle:replica` with `TEST_MODE=true` and the loopback `csi01` replica.
