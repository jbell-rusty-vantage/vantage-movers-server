---
type: Service
title: Granot Release reconciliation
description: Release cases are retired. How Granot Release evidence is handled now and what stays readable.
tags: [granot-lifecycle]
status: current
stale_after: 2027-03-31
resource: src/services/granotLifecycle/discrepancies.ts
applies_to:
  - src/services/granotLifecycle/discrepancies.ts
  - src/models/GranotReleaseReconciliationCase.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/granotLifecycle/discrepancies.ts
  - id: glossary
    resource: docs/operations/shared-glossary.md
    title: Platform glossary
generated:
  by: process:docs-keeper
  at: 2026-09-01T18:20:00Z
---
**Platform glossary:** [glossary](../../operations/shared-glossary.md)  
**Authority (owner surface retired):** [`release-into-booking-intake.md`](https://github.com/jbell-rusty-vantage/vantage-movers-server/blob/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs/knowledge/granot-lifecycle/release-into-booking-intake.md). New Release evidence is booking-case work in [`booking-reconciliation.md`](./booking-reconciliation.md). FINAL SPEC still wins on identity-conflict discrepancy reasons.  
**Primary code:** `src/services/granotLifecycle/discrepancies.ts`, `src/models/GranotReleaseReconciliationCase.ts`
**Domain terms used:** [Granot Release Reconciliation Case](../../operations/shared-glossary.md), [Granot Booking Reconciliation Case](../../operations/shared-glossary.md), [Confirm Granot Cancellation](../../operations/shared-glossary.md), [Synchronization Decision](../../operations/shared-glossary.md), [Granot Observation](../../operations/shared-glossary.md)

# Granot Release reconciliation

**Release cases were retired on December 29, 2026.** Nothing opens, refreshes or closes one, and the three `release-cases/:id/*` routes and their two settings are gone.

| Question | Now |
| --- | --- |
| Where does a Granot Release go? | A browser-extension Release opens or refreshes the ordinary booking case: [booking reconciliation](./booking-reconciliation.md). A Release webhook is [stored as evidence only](./capture.md). |
| How is a cancellation recorded? | From the booking case, `POST /api/v1/admin/granot-lifecycle/booking-cases/:id/confirm-cancellation`, or Record cancellation in Admin. |
| What about identity conflicts on a Release? | Still a Granot Release Discrepancy (`discrepancies.ts`). Correcting one opens the ordinary booking case. |
| Can old Release cases be read? | Yes. `kind=release` in the case list and detail, and the job timeline. They are read-only. The collection was not dropped. |
