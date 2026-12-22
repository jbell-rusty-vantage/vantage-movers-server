---
type: Reference
title: Granot lead-lifecycle spec hub
description: Link hub for the locked Granot lead-lifecycle FINAL SPEC and owner runbooks. Does not copy spec rules.
tags: [granot-lifecycle, spec]
status: draft
stale_after: 2027-02-17
resource: scripts/prototypes/granot-lead-lifecycle/specs/FINAL-SPECIFICATION-GRANOT-LEAD-LIFECYCLE.md
applies_to:
  - scripts/prototypes/granot-lead-lifecycle/specs/FINAL-SPECIFICATION-GRANOT-LEAD-LIFECYCLE.md
  - docs/granot-lead-lifecycle/lifecycle-activation-flags-and-source-policies.md
  - docs/granot-lead-lifecycle/[REDACTED]-operator-runbook.md
  - docs/granot-lead-lifecycle/sprint-progress-through-unit-25.md
  - docs/granot-lead-lifecycle/booking-reconciliation-booked-only-specification.md
  - docs/granot-lead-lifecycle/release-into-booking-intake-specification.md
  - docs/granot-lead-lifecycle/owner-booking-intake-and-lead-attachment-specification.md
  - docs/referral-review-release-first/referral-review-release-first-specification.md
  - docs/dashboard-delete-live-claims/dashboard-delete-live-claims-specification.md
  - docs/call-lead-contact-provenance/call-lead-contact-provenance-specification.md
owners: [team:main-server]
sources:
  - id: final-spec
    resource: scripts/prototypes/granot-lead-lifecycle/specs/FINAL-SPECIFICATION-GRANOT-LEAD-LIFECYCLE.md
    title: FINAL SPECIFICATION GRANOT LEAD LIFECYCLE
  - id: activation-flags
    resource: docs/granot-lead-lifecycle/lifecycle-activation-flags-and-source-policies.md
  - id: operator-runbook
    resource: docs/granot-lead-lifecycle/[REDACTED]-operator-runbook.md
  - id: sprint-progress
    resource: docs/granot-lead-lifecycle/sprint-progress-through-unit-25.md
  - id: booked-only-delta
    resource: docs/granot-lead-lifecycle/booking-reconciliation-booked-only-specification.md
    title: Booking Reconciliation Booked-only trigger and Priority pairing audit
  - id: release-into-booking-intake
    resource: docs/granot-lead-lifecycle/release-into-booking-intake-specification.md
    title: Release into booking intake and Live Events intake link
  - id: owner-booking-intake
    resource: docs/granot-lead-lifecycle/owner-booking-intake-and-lead-attachment-specification.md
    title: Owner booking intake, even Binder, optional Lead, and Connect Booking to Lead
  - id: referral-review-release-first
    resource: docs/referral-review-release-first/referral-review-release-first-specification.md
    title: Referral review Release-first owner commands
  - id: dashboard-delete-live-claims
    resource: docs/dashboard-delete-live-claims/dashboard-delete-live-claims-specification.md
    title: Dashboard delete releases live Booking and Cancellation claims
generated:
  by: process:docs-keeper
  at: 2026-09-04T20:00:00Z
---

# Granot lead-lifecycle spec hub

This file is a **Reference** hub only. It points at the locked contract and owner runbooks. It does not restamp those files and does not copy FINAL SPEC rules, invariants, or unit text.

- [FINAL SPECIFICATION GRANOT LEAD LIFECYCLE](../../../scripts/prototypes/granot-lead-lifecycle/specs/FINAL-SPECIFICATION-GRANOT-LEAD-LIFECYCLE.md) — locked contract (do not OKF-ify).
- [Booking Reconciliation Booked-only trigger and Priority pairing](../../granot-lead-lifecycle/booking-reconciliation-booked-only-specification.md) — delta that supersedes FINAL SPEC §19 trigger and AC-18. AC-P5 superseded by Release-into-intake.
- [Release into booking intake and Live Events link](../../granot-lead-lifecycle/release-into-booking-intake-specification.md) — Releas / Release upsert onto the Granot Booking Reconciliation Case; cancellation intakes retired; Live Events → booking intake. Pointer: [`release-into-booking-intake.md`](./release-into-booking-intake.md).
- [Owner booking intake and lead attachment](../../granot-lead-lifecycle/owner-booking-intake-and-lead-attachment-specification.md) — prerequisite for Owner Daily. §5 even Binder, BILA-01 intake any-known-contact search/display, BILA-02 optional Lead on Confirm, and BILA-03 Connect Booking to Lead from `/bookings` are current; unmasking is not implemented. Pointer: [`owner-booking-intake.md`](./owner-booking-intake.md).
- [Referral review Release-first owner commands](../../referral-review-release-first/referral-review-release-first-specification.md) — Referral `review_existing_booking` first evidence may be Release; Owner No Action / Update / Cancel revalidate live Referral policy, not Booked-on-`evidence[0]`. Create Referral Booking minting stays Booked-only. Pointer: [`referral-review-release-first.md`](./referral-review-release-first.md). Delivery: [`README.md`](../../referral-review-release-first/README.md).
- [Dashboard delete live claims](../../dashboard-delete-live-claims/dashboard-delete-live-claims-specification.md) — Booking delete releases the active Granot Record Link `booking_ref` and an open booking case `deterministic_booking_id`. Cancellation delete keeps its current unwind. Delivery: [`README.md`](../../dashboard-delete-live-claims/README.md).
- [Booking intake Form Lead contact snapshots](../../granot-lead-lifecycle/booking-intake-form-lead-contact-snapshots-specification.md) — **superseded.** BILA-01 shipped intake search/display. Do not implement from this draft. Remaining slices live in the [booking-intake robustness pack](../../booking-intake-lead-attachment/README.md).
- [Call Lead contact provenance](../../call-lead-contact-provenance/call-lead-contact-provenance-specification.md) — operational phone stays the ingested caller; Granot contact coalesces on `granot_contact_snapshot` by Job Number; HTTP Automation and extension apply share the processor; Owner desk search is any-known-contact. Delivery: [`call-lead-contact-provenance/README.md`](../../call-lead-contact-provenance/README.md). Do not copy rules here.
- [Lifecycle activation flags and source policies](../../granot-lead-lifecycle/lifecycle-activation-flags-and-source-policies.md)
- [Owner operator runbook](../../granot-lead-lifecycle/[REDACTED]-operator-runbook.md)
- [Sprint progress through Unit 25](../../granot-lead-lifecycle/sprint-progress-through-unit-25.md)

## Removed source paths

None of the files linked above remain in the working tree. Read them from git history:

| Linked path | Removed in | Read with |
| --- | --- | --- |
| `scripts/prototypes/granot-lead-lifecycle/specs/*` (FINAL SPEC) | `ce5f856c`, 2026-09-24 (`scripts/` became local-only) | `git show ce5f856c^:<path>` |
| `docs/granot-lead-lifecycle/*`, `docs/call-lead-contact-provenance/*`, `docs/booking-intake-lead-attachment/*`, `docs/exact-job-booking-attach/*` | `259b8b72`, 2026-09-10 | `git show 259b8b72^:<path>` |
| `docs/referral-review-release-first/*`, `docs/dashboard-delete-live-claims/*`, `docs/owner-booking-intake-presentation/*` | `b67f740f`, 2026-10-03 | `git show b67f740f^:<path>` |

The pointer Services in this folder remain the current code-facing summaries. Granot collections, indexes and read paths after the November 17–19 optimization releases are in [storage and retention](./storage-retention-operations.md#storage-indexes-and-read-paths).

Service concepts for capture, apply, processor, and cases stay in the inventory files listed from [`docs/index.md`](../../index.md). Query with `pnpm okf:query --tag granot-lifecycle`.
