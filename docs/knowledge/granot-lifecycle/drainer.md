---
type: Service
title: "Granot lifecycle claim and drain (`granotLifecycle/drainer`)"
description: Fenced claim/lease, queue/cron drain, dead letter, and Owner requeue. No Lead or Booking effects.
tags: [granot-lifecycle]
status: draft
stale_after: 2026-12-19
resource: src/services/granotLifecycle/drainer.ts
applies_to:
  - src/services/granotLifecycle/drainer.ts
  - src/services/granotLifecycle/operations.ts
  - api/queues/granot-lifecycle-consumer.ts
  - src/routes/granot-lifecycle-cron.routes.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/granotLifecycle/drainer.ts
  - id: glossary
    resource: ../CONTEXT.md
    title: Platform glossary
  - id: adr-0001
    resource: ../docs/adr/0001-mongodb-system-of-record.md
generated:
  by: process:okf-docs-optimization
  at: 2026-08-22T06:52:00Z
---
**Platform glossary:** [glossary](../../operations/shared-glossary.md)  
**Primary code:** `src/services/granotLifecycle/drainer.ts`, `src/services/granotLifecycle/operations.ts` (requeue), `api/queues/granot-lifecycle-consumer.ts`, `src/routes/granot-lifecycle-cron.routes.ts`  
**Domain terms used:** [Granot Observation Receipt](../../operations/shared-glossary.md), [Synchronization Decision](../../operations/shared-glossary.md), [System of Record](../../operations/shared-glossary.md)

# Granot lifecycle claim and drain (`granotLifecycle/drainer`)

**Role:** Turn Mongo receipt work state into one fenced execution path shared by the queue consumer, five-minute cron, synchronous extension and pre-cutover automation apply, and Owner requeue. Queue messages are wake-ups only. This module does not match Leads, invent `pending_match`, or mutate official Lead/Booking/Cancellation facts.

## Shared entry

Callers pass receipt identity only. The claim predicate is the Section 26 filter: due `pending` / `retry_scheduled` / expired `claimed`, then `$set` claimed + lease owner + five-minute lease and `$inc` `technical_attempts`. Requested-ID claims add `_id`. Due scan batch is 20 with concurrency 4. Lease renew interval is 2 minutes (`LEASE_RENEW_INTERVAL_MS`).

Renew and every success/retry/dead-letter finalization are fenced by `{_id, state:claimed, lease_owner}`. A zero match means lease lost: stop, write no final state, launch no replacement processor.

For accepted Lead outcomes, the transaction verifies the Decision and Observation, certifies the current winning Lead and stores its reference in the fenced receipt completion. Losing the receipt lease rolls back the Lead proof. Later reconciliation can use the stored reference to invalidate the proof.

Successful completion stores the replay result for channel receipts and sets `processing.retention_review_at` to completion plus 24 hours and one minute for a Form Lead or Call Lead target with an `already_current`, `stale`, `created`, `linked` or `applied` outcome. A receipt load falls back to `granot_archived_receipts` by original ID when the hot receipt was retired. A Decision load falls back to the case copy and then the GCS archive catalog by original Decision ID ([`completedWebhooks.ts`](../../../src/services/granotHistory/completedWebhooks.ts), [`caseEvidence.ts`](../../../src/services/granotLifecycle/caseEvidence.ts)).

Processing disabled: no claim, safe skipped run (`claimAndProcessOrPoll` returns `{ status: "skipped", reason: "processing_disabled" }`). Capture and due work remain intact. If the processor is invoked directly with processing off, it throws `ProcessingDisabledError`.

`claimAndProcessOrPoll(receipt_id)` lives in this module (not `operations.ts`). Sync poll deadline is 5 seconds with exponential backoff (`syncPollBackoffMs`). Queue `parseReceiptWakeup` accepts `{ receipt_id }` or a Vercel `{ data: { receipt_id } }` wrapper; any other shape fails.

## Technical vs business clocks

- Technical failure (no Decision): attempts 1–9 → `retry_scheduled` at `min(6h, 30s * 2^(attempt-1))` plus 0–25% jitter; attempt 10 → `dead_letter`.
- Successful processor result resets `technical_attempts` to 0 so the stored value is the consecutive technical-failure budget.
- `pending_match` increments `match_attempt` once and schedules the next absolute offset from immutable `captured_at`: immediate → 1m → 5m → 15m → 1h → 2h → 6h → 12h → 24h. At or after 24 hours the Unit 15 processor emits `unmatched` / `match_window_expired` and the receipt completes. The drainer does not fabricate that Decision.
- Every other known `SynchronizationOutcome` completes. Unknown outcomes fail closed as a technical contract error.

## Requeue

`POST /api/v1/admin/granot-lifecycle/receipts/:id/requeue` is Owner-only. Body is `{ reason }` (trim 10–500, unknown keys rejected). Only `dead_letter` is eligible. One replica-set transaction sets `pending`, due now, clears lease/error/completion, resets the technical budget, increments `manual_requeue_count`, preserves evidence/`match_attempt`/latest Decision, and writes one PII-safe provenance row in the same transaction: a `domain_command_executions` row `granot_lifecycle.receipt.requeue` with the Owner actor, reason, `dead_letter` → `pending` and the new count, idempotent on `granot_lifecycle.receipt.requeue:<receipt id>:<manual_requeue_count>`. (It was an Operational Event before the 2026-10 server/admin slimming.) Requeue itself runs no processor.

## Observability

Metrics: `granot_lifecycle_queue_due`, `granot_lifecycle_oldest_due_seconds`, `granot_lifecycle_claim_recoveries_total`, `granot_lifecycle_technical_retries_total{code}`, `granot_lifecycle_dead_letters_total{code}`. Labels are bounded error codes only. Last queue/cron run and the claim-recovery window come from the bounded `granot_lifecycle_health_state` collection (`last_run:<queue|cron>` rows and `claim_recovered` minute buckets), not from Operational Events, which were retired. See [observability.md](./observability.md).

## Related

- Capture remains receipt-first ([`capture.md`](./capture.md)).
- Processor remains callable and policy-owning ([`processor.md`](./processor.md)).
- Software map: [`granot-lifecycle-capture.mdc`](../../../.cursor/rules/granot-lifecycle-capture.mdc).
