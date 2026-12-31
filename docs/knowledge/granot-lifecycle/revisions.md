---
type: Service
title: Aggregate revisions (Unit 09 foundation)
description: domain_revision CAS primitive and Lead provenance storage fields. Public DTOs reject these fields.
tags: [granot-lifecycle]
status: current
stale_after: 2027-03-31
resource: src/services/granotLifecycle/aggregateRevision.ts
applies_to:
  - src/models/granotLifecycleSchemas.ts
  - src/services/granotLifecycle/aggregateRevision.ts
  - src/services/granotLifecycle/trustedLeadCreateValidation.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/granotLifecycle/aggregateRevision.ts
  - id: glossary
    resource: docs/operations/shared-glossary.md
    title: Platform glossary
generated:
  by: process:okf-docs-optimization
  at: 2026-08-22T06:52:00Z
---
**Platform glossary:** [glossary](../../operations/shared-glossary.md)  
**Authority:** Final Granot Lead Lifecycle specification Sections 14.1, 23.2, 34.3–34.5  
**Primary code:** `src/models/granotLifecycleSchemas.ts`, `src/services/granotLifecycle/aggregateRevision.ts`, `src/services/granotLifecycle/trustedLeadCreateValidation.ts`  
**Domain terms used:** [Form Lead](../../operations/shared-glossary.md), [Call Lead](../../operations/shared-glossary.md), [Booking](../../operations/shared-glossary.md), [Cancellation](../../operations/shared-glossary.md), [System of Record](../../operations/shared-glossary.md), [Job Number](../../operations/shared-glossary.md)

# Aggregate revisions (Unit 09 foundation)

**System of Record:** MongoDB. `domain_revision` is durable aggregate metadata, not a Sheet or memory counter. `__v` may remain for Mongoose compatibility and is not the lifecycle contract.

## Fields on Form Lead, Call Lead, Booking, and Cancellation

| Field | Rule |
|-------|------|
| `domain_revision` | Required nonnegative integer. New documents default to `0`. Revision `0` means no authoritative post-boundary lifecycle change has been recorded. |
| `last_change_id` / `last_changed_at` | Optional pair. Both absent until an existing canonical adapter records a real `EntityChange`. One-sided pairs fail validation. |
| `change_history_started_at` | Honest start-of-history boundary. New documents receive trusted server creation time. Clients cannot supply it. Write-once outside the reviewed migration seam. |

Public/admin DTOs reject these fields and the Unit 12 Lead provenance fields (`ingestion_origin`, ingested/Granot snapshots, current provenance, temporal winner, `granot_contact_revision`, bounded contact summary, Call `ringcentral_convergence`). Shared provenance/temporal/convergence sub-schemas in `granotLifecycleSchemas.ts` are storage only. Trusted Granot create validators (`trustedLeadCreateValidation.ts`) force `post_to_granot=false` and are invoked only by `createLeadFromGranot`. That command stamps the Lead creation Change (`revision_before:0`) and the active Record Link Change in the same transaction.

## Compare-and-swap primitive

Later authoritative mutations must filter `{ _id, domain_revision: expected }` and increment once. A zero-row filter is `DOMAIN_REVISION_CONFLICT`. Existing adapters and `createLeadFromGranot` / `synchronizeLeadFromGranot` / Owner Booking and Release commands stamp this pair from the persisted `EntityChange`.

Shipped, flag-gated Owner commands:

| Command | Gate(s) |
|---------|---------|
| `confirmGranotBooking`, Booking `updateBooking`, `resolveGranotBookingCaseNoAction` | `GRANOT_LIFECYCLE_BOOKING_COMMANDS_ENABLED` |
| `createReferralBooking` | Booking-command **and** `GRANOT_LIFECYCLE_REFERRAL_BOOKING_ENABLED` |
| `reEvaluateGranotDiscrepancy`, `correctGranotRecordLink`, `resolveGranotDiscrepancyNoAction` | registered in `domainCommands/`; Owner routes exist |

The checked-in defaults keep every command flag false; Production sets its own values. Lifecycle Lead, Booking, Release and discrepancy commands each call `executeIdempotentCanonicalCommand` from their own module.

## Related

- [`form-lead.md`](../services/form-lead.md), [`call-lead.md`](../services/call-lead.md), [`bookings.md`](../services/bookings.md), [`cancelled-lead.md`](../services/cancelled-lead.md)
- [`processor.md`](./processor.md) — `createLeadFromGranot` and `synchronizeLeadFromGranot` persist creation/mutation Changes in the executor transaction
