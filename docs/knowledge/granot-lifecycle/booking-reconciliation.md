---
type: Service
title: "Granot Booking reconciliation (`granotLifecycle/bookingReconciliation`)"
description: Booking-case open/refresh for Booked or Release evidence, plus gated Owner confirm, update, referral, Confirm Granot Cancellation, and No Action.
tags: [granot-lifecycle, booking, booking-intake, to-finish]
status: draft
stale_after: 2027-02-28
resource: src/services/granotLifecycle/bookingReconciliation.ts
applies_to:
  - src/services/granotLifecycle/bookingReconciliation.ts
  - src/services/granotLifecycle/bookingIntakeLatestAction.ts
  - src/services/granotLifecycle/bookingPriorityPairing.ts
  - src/services/granotLifecycle/bookingConfirmation.ts
  - src/services/granotLifecycle/confirmAttachment.ts
  - src/services/granotLifecycle/bookingOwnerCommands.ts
  - src/services/granotLifecycle/officialCancellationWrite.ts
  - src/services/granotLifecycle/referralBooking.ts
  - src/models/GranotBookingReconciliationCase.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/granotLifecycle/bookingReconciliation.ts
  - id: glossary
    resource: docs/operations/shared-glossary.md
    title: Platform glossary
generated:
  by: process:docs-keeper
  at: 2026-09-14T20:35:00Z
---
**Platform glossary:** [glossary](../../operations/shared-glossary.md)  
**Authority (Release routing, booking-intake upsert, Confirm Granot Cancellation on a booking case):** [`release-into-booking-intake.md`](https://github.com/jbell-rusty-vantage/vantage-movers-server/blob/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs/knowledge/granot-lifecycle/release-into-booking-intake.md). Booked-only still wins on Priority 5, pairing, AC-18 / AC-P1–P4 / AC-P6–P8 (AC-P5 superseded). FINAL SPEC still wins on uniqueness, revisions, Referral, official-field blankness, and identity-conflict discrepancies.  
**Primary code:** `src/services/granotLifecycle/bookingReconciliation.ts`, `bookingIntakeLatestAction.ts`, `bookingPriorityPairing.ts`, `bookingConfirmation.ts`, `confirmAttachment.ts`, `bookingOwnerCommands.ts`, `officialCancellationWrite.ts`, `referralBooking.ts`, `src/models/GranotBookingReconciliationCase.ts`, `src/services/granotLifecycle/processor.ts`
**Domain terms used:** [Granot Booking Reconciliation Case](../../operations/shared-glossary.md), [Granot Booking Action](../../operations/shared-glossary.md), [Booking Priority Pairing](../../operations/shared-glossary.md), [Referral Booking](../../operations/shared-glossary.md), [Leadless Booking](../../operations/shared-glossary.md), [Update Existing Booking](../../operations/shared-glossary.md), [Confirm Granot Cancellation](../../operations/shared-glossary.md), [No Action](../../operations/shared-glossary.md), [Synchronization Decision](../../operations/shared-glossary.md), [Granot Observation](../../operations/shared-glossary.md), [Source Scope](../../operations/shared-glossary.md)

# Granot Booking reconciliation (`granotLifecycle/bookingReconciliation`)

**Overview first:** [how a booking gets in and what is waiting on whom](../lead-lifecycle/booking-intake.md).

**Role:** Persist evidence-backed owner work for actual Booked **or** Release [Granot Booking Action](../../operations/shared-glossary.md) observations. A case is not a Booking. Official Booking or Cancellation changes occur only through explicit Owner commands. [Booking Priority Pairing](../../operations/shared-glossary.md) is an audit projection on the case, not a trigger.

## Trigger and routing

**Since December 30, 2026 only an Owner resolving a Granot discrepancy opens a case.** Browser extension receipts skip this module and booking webhooks are only stored, so the automatic path below has no live input.

The channel-neutral processor is the only **automatic** caller (`maybeReconcileBooking`). `discrepancyOwnerCommands.ts` may also call `reconcileBookingCaseAfterDiscrepancy` after an Owner discrepancy correction. Automatic open/refresh passes only immutable Observation/Decision IDs after activation, live-mode classification, source policy/identity, and the exact Booking-case gate snapshot. Historical shadow, live shadow, disabled gates, Priority 5, missing Job, and unsupported evidence create no case.

| Current evidence/fact | Result |
| --- | --- |
| Priority `5` without Booked | `not_booking_evidence`; no case; Observation may apply lead desired-state |
| actual Booked or Release, no Booking | open/refresh `create_missing_booking`; ambiguous Lead means no suggestion |
| actual Booked or Release, one active Booking | open/refresh `review_existing_booking` with its ID |
| Booking without Lead, `booking_origin=employee_booking` (or existing employee case) | delegate to that `BookingLeadReconciliationCase`; persist Decision and stop if the employee case is missing (`employee_reconciliation_missing`). Employee pending Leadless path unchanged |
| Booking without Lead, Granot official Leadless | open/refresh `review_existing_booking` with the Booking ID. Do not fail closed. Confirm does not open a `BookingLeadReconciliationCase` |
| officially cancelled Booking + **Booked** | `booked_after_official_cancellation` → processor persists a discrepancy (no Booking case) |
| officially cancelled Booking + **Release** | `already_current` / `booking_already_cancelled`; Decision only; no case, no discrepancy |
| actual Booked or Release from exact reviewed Referral, no Booking | open/refresh `create_referral_booking`; no Source Scope, suggestion, or Lead search |
| actual Booked or Release with one active Referral Booking | open/refresh `review_existing_booking` with its ID and no Lead requirement |
| Priority-only Referral | no case |
| identity/Job/source conflict on actual Booked | typed `booked_*` discrepancy; processor persists via `createGranotDiscrepancies` |
| identity/Job/source conflict on actual Release | typed `release_*` discrepancy (`release_record_link_conflict` / `release_job_number_conflict` / `release_source_scope_conflict`); no booking case |
| missing Booking + Release (no identity conflict) | booking intake evidence; **not** `release_without_vantage_booking` |

Classifier `evidence_action` for new traffic is `booked` or `release`; it never emits `priority_5`. Stored evidence still allows historical `priority_5` rows. Priority validity never suppresses a valid Booked or Release action. Persist and `reconcileBookingCaseAfterDiscrepancy` fail closed unless the classification is actual Booked or Release. New Release evidence does not open or refresh a Granot Release Reconciliation Case.

`latest_action` is derived by `selectBookingIntakeLatestAction` (`bookingIntakeLatestAction.ts`): temporally latest evidence row (`captured_at`, then Observation ObjectId hex). Historical `priority_5` never wins when any `booked` or `release` row exists. Projections use this for list/detail and Confirm Granot Cancellation capability.

On Booked open or a new Booked evidence append, the same transaction writes an optional `priority_pairing` snapshot from `projectBookingPriorityPairing`: pairing class (`priority_5_then_booked` | `booked_carries_priority_5` | `booked_without_priority_5`), creating Booked Observation id and Priority flags, and preceding Priority 5 Observation id/time when one exists. `later_priority_5` is never stored. Exact Observation replay does not rewrite the snapshot. Pairing never increments `case_revision` by itself. Pairing stays **Booked-only**: Release persist omits `priority_pairing` and does not wipe an existing snapshot. Release-only cases have `priority_pairing: null`. A later Booked on the same case computes pairing as today. Historical Priority-5-only cases keep their evidence and have no pairing snapshot.

## Transaction, uniqueness, and revisions

Within one Mongo transaction the service rereads the Observation, active link, current Unit 14 identity, deterministic Booking/Cancellation facts, and current employee reconciliation work. It finds the open `{job, booked}` case; otherwise it allocates `max(sequence_number)+1`. The case write and effect-bearing immutable Decision commit together. Duplicate/open/sequence races receive at most one explicit retry.

The exact unique indexes are open `{normalized_job_no, action_kind}` (partial on `state:"open"`) and `{normalized_job_no, action_kind, sequence_number}`. Three additional read indexes cover state/evidence time, Booking/state, and suggested Lead/state. Migration report masks Job/document identifiers, reports collisions before unique creation, creates non-unique definitions first, and never applies without explicit authorization.

Open starts with `case_revision=1`, `evidence_revision=1`. A new Observation appends the four-field evidence tuple and increments only `evidence_revision`; exact replay changes nothing. Suggestion/current-work changes increment `case_revision`. A refresh never changes the case's mode: a `create_missing_booking` case stays one even after the job is booked another way. Resolved rows cannot be reopened or otherwise modified, and later evidence creates the next sequence. Evidence refresh therefore never stales an Owner draft keyed by `case_revision`.

**Spelling.** Cases key on the exact `normalized_job_no`, so `P5556759` and `5556759` open separate cases. Booking lookup in identity is prefix-equivalent and finds the same Booking for both. Confirm's own check for an existing Booking uses the exact key.

## Owner commands

| Method | Path | Command | HTTP |
|--------|------|---------|------|
| `POST` | `/api/v1/admin/granot-lifecycle/booking-cases/:id/confirm-booking` | `confirmGranotBooking` | 201 (200 on replay/`already_satisfied`) |
| `POST` | `.../update-booking` | `updateBooking` (route telemetry `updateGranotBooking`) | 200 |
| `POST` | `.../create-referral-booking` | `createReferralBooking` (route telemetry `createGranotReferralBooking`) | 201 (200 on replay/`already_satisfied`) |
| `POST` | `.../confirm-cancellation` | `confirmCancellation` (route telemetry `confirmGranotCancellation`, `case_kind: "booking"`) | 201 (200 on replay/`already_satisfied`) |
| `POST` | `.../no-action` | `resolveGranotBookingCaseNoAction` (route telemetry `resolveGranotBookingNoAction`) | 200 |

Every command requires `requireRegistryOwnerActor`, one strict `Idempotency-Key`, the first case-evidence Receipt/Observation/Decision chain and an enabled Booking-command gate. Every command except No Action also needs current reviewed Registry/source facts. Flag-off is **422** `POLICY_BLOCKED`. Stale case/Booking revision is **409** `CASE_REVISION_CONFLICT` / `DOMAIN_REVISION_CONFLICT`. Checked-in command defaults remain false.

- Official `official_booking_details` accept `book_date`, `deposit_amount`, `total_binder_amount`, `merchant_id`, `primary_agent_id`, and optional `secondary_agent_id`. Per-agent `agent_allocations[]` is rejected. Stored `BookedLead.agent_allocations` come from `officialBookingAllocations` (even-cent split). See [`agent-allocation.md`](../services/agent-allocation.md). Confirm `selected_lead` is optional. Connect Booking to Lead ships from `/bookings` or `/manual` ([`bookings.md`](../services/bookings.md)); unmasking is not implemented.
- `confirmGranotBooking` resolves an open `create_missing_booking` case. Official details are required. Attachment is server-owned in `resolveConfirmAttachment`: Owner `selected_lead` always wins (Duplicate/Bad/cancelled rejected; all-scope needs a 10–500 override); unique high suggestion auto-attaches only when `confidence === "high"` and the match method is in `HIGH_CONFIDENCE_BOOKING_MATCH_METHODS`; medium / none / `source_scoped_contact` is Leadless. Attached persist is unchanged eligibility/override/CAS; a lost claim fails closed (`IDENTITY_CONFLICT` / `DOMAIN_REVISION_CONFLICT`) and does not fall through to Leadless. Leadless persist writes official `is_leadless_booking: true`, no `lead_ref`, customer from Observation contact, booking-only Record Link, Master Booked intent, and `owner_notice`. Same-state existing Booking plus matching Record Link is `already_satisfied`. For an attached Lead, that includes a Booking that Book lead filed, whose Record Link has no `booking_ref` yet (#287). An attached or leadless Confirm stamps `source_granularity` with basis `granot`. A sent `customer_name` means No lead and turns off auto-attach. A [Form–Call pair](../lead-lifecycle/form-call-siblings.md) never auto-attaches the Call.
- `updateBooking` is available only for open `review_existing_booking`. It revalidates the deterministic active Booking, normalized Job, linked Lead/source **or** Granot official Leadless (`isGranotOfficialLeadlessBooking`: leadless, not referral, not `employee_booking` origin, no `lead_ref`/`lead_model`), optional active Record Link, exact Booking/case revisions, and active Agent/Merchant IDs. It fully replaces only Book Date, Agent allocations, total Binder, Deposit, and Merchant; derived deposit thresholds alone may mirror to an already-linked Lead. One transaction writes aggregate Change(s), case resolution, Command, and one coalescible queued intent (`booking_chain` / `booked_lead.update` when attached; `booked_lead` / `booked_lead.update` when Leadless). Identity/source/contact/local/submission/cancellation fields cannot change.
- `confirmCancellation` is [Confirm Granot Cancellation](../../operations/shared-glossary.md) on the **booking** case. It is allowed only when the case is open, mode is `review_existing_booking`, `selectBookingIntakeLatestAction(evidence) === "release"`, a deterministic official Booking is still active, and `GRANOT_LIFECYCLE_BOOKING_COMMANDS_ENABLED` is true. It does **not** require Release case/command flags. Create-missing and create-referral never expose this command, even when `latest_action === "release"`. Wrong posture (including latest Booked on review) is **409** `CASE_REVISION_CONFLICT` and writes no Cancellation. Official write + case-resolve CAS is shared with the historical Release command (`officialCancellationWrite.ts`). Input equals today's Release confirm: `expected_case_revision`, `expected_booking_revision`, official `cancel_date`, `refund_amount`, optional reason/notes/`cancelled_by`. One `Idempotency-Key`. Owner actor.
- `resolveGranotBookingCaseNoAction` closes any open case: create-missing, create-referral or review-existing. It checks no source policy and no source scope (#298, December 21, 2026), so a case pinned to an old Referral policy, or with no source, can still be closed. It keeps the Booking-command flag, plus the Referral flag when the case has no source scope. Optional reason code/text are metadata only ([the list](../lead-lifecycle/booking-intake.md#to-finish-cases)). Admin's `/intakes` offers it on every open case: **No action** on a review, **Close without a booking** on the others. Its transaction writes the Command plus one case resolution/revision and creates no aggregate revision, `EntityChange`, Sheet Sync intent, link, discrepancy, notification, or replacement case.
- `createReferralBooking` is available only for open `create_referral_booking` behind both Booking-command and Referral gates. It derives the accepted first Observation/Decision and exact reviewed Referral source from immutable evidence, accepts only complete blank-entered official fields, and atomically creates one no-Lead Referral Booking, one active booking-only Record Link, two Changes, case resolution, Command, and one `booked_lead` / `referral_booking.create` intent. The planner targets only Master Booked.
- Existing Referral `review_existing_booking` reuses full official update and No Action. The update revalidates the Referral Decision/source policy, never attaches or mutates a Lead/Source Scope, and queues `referral_booking.update` as a master-only Booking write. Referral update and cancellation revalidate first-evidence Decision/policy; first action may be Booked or Release. Latest action still gates Confirm Granot Cancellation.

Exact replay returns the durable result. A same-state update resolves `already_satisfied` without aggregate Change/outbox. Case and Booking compare-and-swap filters produce one winner; stale case, stale/cancelled Booking, and link/Job/source incompatibility fail closed. External Sheet delivery is post-commit only.

## Suggestions, privacy, and posture

Suggestions are projections of the current Unit 14 identity result. Record Link, exact Form, exact Call Job, and Booking-owner evidence are high confidence; Source Scope contact is medium; ambiguity has no suggestion. Unit 23's case-scoped browser additionally queries current eligible Leads for Owner review, defaults to Source Scope, and marks all-scope rows with override-warning metadata. Duplicate Form and Bad Form rows are excluded server-side. Browsing and the 24-hour identity refresh never attach or correct a Lead. After those 24 hours, the browser still lists the case's saved suggestion as `saved_case_suggestion` (medium confidence). Case detail reports `candidate_search.attaches_saved_lead` when a Confirm with no selection would attach it (#289).

Evidence contains IDs, capture time, and action only. Bounded display context is separate and never becomes an official Booking input. Open/refresh events contain masked IDs; `granot_lifecycle_open_cases{kind="booking",mode}` is recomputed cardinality, so evidence refresh does not increment it.

`GRANOT_LIFECYCLE_BOOKING_CASES_ENABLED`, `GRANOT_LIFECYCLE_BOOKING_COMMANDS_ENABLED` and `GRANOT_LIFECYCLE_REFERRAL_BOOKING_ENABLED` default to false in code. **In production all three are in use:** cases open, and the Owner files and closes them (production use recorded through December 21, 2026). A local `.env` usually leaves them off. Referral reads remain visible when evidence exists, while create/update/No Action capabilities require the command and Referral gates. // pragma: allowlist secret
