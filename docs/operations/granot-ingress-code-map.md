---
type: Reference
title: Granot scheduled automation and webhook implementation map
description: Estimates and Priority Pool collection, lifecycle receipts, queues, cron recovery and Lead updates.
status: active
tags: [granot, lead-lifecycle, webhooks, queues]
---

# Granot scheduled updates and webhook code map

Use [the collector contract](../knowledge/services/granot-http-collector.md) for coverage and workflow rules, [Granot effects on Leads](../knowledge/lead-lifecycle/granot-effects.md) for field ownership, and [the Granot runbook](granot.md) to trace an individual scheduled action on a verified local replica. This map describes the checked-out implementation and Vercel configuration.

## Granot's webhooks are off

**Granot turned off all three webhooks on December 21, 2026, because of security issues it encountered** (jbell). The last delivery was at 15:25 UTC that day. It is Granot's decision, not a fault in our routes, secret or queue. No return date is known. The routes stay deployed.

| What the webhooks gave us | What happens now |
| --- | --- |
| Priority and other lead updates within minutes | The five scheduled runs update leads that already exist |
| Booked and Release events, which opened To finish cases | Only an Owner resolving a Granot discrepancy in Admin [opens a case](../knowledge/lead-lifecycle/booking-intake.md#to-finish-cases). **A quiet To finish list does not mean there were no bookings.** |
| Granot's booked status on a job | Our copy is stale from December 21. The scheduled runs read follow-up Estimates, not booked jobs |
| New Form Leads from `lead_created` | None. Website forms and RingCentral calls never depended on it |

- **New sales** come from the Owner's workbook: use the sales to finalize list and [Booking Compare](../knowledge/services/booking-compare.md), or file them in Admin. See [how a booking gets in](../knowledge/lead-lifecycle/booking-intake.md).
- **Nothing alerts on the silence.** Admin's "Moving software: Synced" and the lifecycle health checks can look fine while no webhook arrives.

**If Granot turns them on again:**

| Webhook | Effect |
| --- | --- |
| `priority_updated` | Updates existing leads, as the scheduled runs do. It never creates one |
| `lead_created` | [Stored in Cloud Storage only](../knowledge/granot-lifecycle/capture.md#webhooks-that-are-only-stored) (jbell, December 30, 2026). It creates and updates nothing. It is kept for the outbound voice agent planned for later |
| `booking_status_changed` | [Stored in Cloud Storage only](../knowledge/granot-lifecycle/capture.md#webhooks-that-are-only-stored) |

Then use Booking Compare to find what was missed since December 21, and update this section.

## Routes, schedules and workers

| Entry point | Configured cadence | Handler and work |
| --- | --- | --- |
| `/api/cron/granot-estimates-in-process` | `0 * * * *` | [`granot-automation-cron.routes.ts`](../../src/routes/granot-automation-cron.routes.ts) freezes and dispatches Estimates and eligible Pool slots. Runs one local worker pass when dispatch produces no queue wake-up. |
| `/api/cron/granot-automation-heartbeat` | `*/5 * * * *` | Same router calls `recoverGranotRuns` to resume saved schedule dispatch and wake due durable runs. |
| `POST /api/webhooks/granot/lead-created` | Provider push ([off](#granots-webhooks-are-off)) | [`granot-webhook.routes.ts`](../../src/routes/granot-webhook.routes.ts) stores `lead_created` in Cloud Storage and does nothing else. [Details](../knowledge/granot-lifecycle/capture.md#webhooks-that-are-only-stored) |
| `POST /api/webhooks/granot/priority-updated` | Provider push (off) | Same router captures `priority_updated`. |
| `POST /api/webhooks/granot/booking-status-changed` | Provider push (off) | Same router stores `booking_status_changed` in Cloud Storage and does nothing else. [Details](../knowledge/granot-lifecycle/capture.md#webhooks-that-are-only-stored) |
| `/api/cron/granot-lifecycle-drain` | `*/5 * * * *` | [`granot-lifecycle-cron.routes.ts`](../../src/routes/granot-lifecycle-cron.routes.ts) calls `drainDueReceipts("cron")` for captured receipts. |
| `/api/cron/granot-storage-retention` | `*/2 * * * *` | [`granot-retention-cron.routes.ts`](../../src/routes/granot-retention-cron.routes.ts) handles storage retention. See [retention operations](../knowledge/granot-lifecycle/storage-retention-operations.md). |

[`vercel.json`](../../vercel.json) registers the schedules and queue triggers. [`src/app.ts`](../../src/app.ts) mounts the Express endpoints, and [`api/index.ts`](../../api/index.ts) is the Vercel HTTP entry point. The automation and lifecycle crons accept `CRON_SECRET` as a bearer token or `x-cron-secret`. Each queue has its own Vercel function. The `granot-automation-events*` trigger calls [the automation consumer](../../api/queues/granot-automation-consumer.ts), which runs `runGranotWorker` and `continueGranotRuns`. The `granot-lifecycle-events*` trigger calls [the lifecycle consumer](../../api/queues/granot-lifecycle-consumer.ts), which validates `{ receipt_id }` and calls `drainRequestedReceipt`. Both triggers specify a 30-second retry. See [queue credential rejection behavior](README.md) for stale deployment recovery.

## Scheduled Estimates and Priority Pool

- [`estimatesCronDecision`](../../src/services/granotHttpCollector/estimatesCron.ts) gates the hourly Vercel invocation to **08:00, 11:00, 14:00, 17:00 and 20:00 America/New_York** (`ESTIMATES_RUN_HOURS`; hourly until December 21, 2026). [`poolCronDuties`](../../src/services/granotHttpCollector/poolCron.ts) adds `pool_refresh` in the same five slots and daily 08:00 `pool_discovery` only when the route sees active Outreach configuration with Pool enabled. Discovery scans from January 1, 2020 through the current local date and preserves the legacy `:6:pool_discovery` slot key. ALL and refresh cover the trailing 90 inclusive provider Open Dates and older observed provider Open Date months. Refresh waits for complete ALL collection for the correlated slot. Discovery can proceed independently.
- [`runWorkflow.ts`](../../src/services/granotHttpCollector/runWorkflow.ts) owns `createEstimatesSchedule`, `dispatchEstimatesSchedule`, `runGranotWorker`, `planScheduledEstimatesRun` and `recoverGranotRuns`. First insert freezes the slot in `granot_estimates_schedule_slots`, and deterministic children enter `granot_automation_runs`. The account lease fences collection and apply. [`estimatesCollection.ts`](../../src/services/granotHttpCollector/estimatesCollection.ts) collects authenticated Granot HTTP rows, and [`planEstimatesIdentities`](../../src/services/granotHttpCollector/estimatesIdentityPlanning.ts) uses source-scoped identity and the canonical desired state to select actions. [Collector credential configuration](../../src/services/granotHttpCollector/credentials.ts) is separate from incoming cron/webhook auth.
- A queued child moves through planning and, when it has approvable actions, applying. The scheduler system actor seals and approves selected actions. One consumer wake-up works runs for up to 90 seconds on a single Granot login (`withSharedGranotSession`, #304), and a queued run past its expiry is retired without logging in (#303). Each immutable operation ID is `run_id:action_id`. Apply checks the lease, checksum, selected action and original 24-hour expiry. Preserve the provider's `collection_captured_at` as the observation clock. A successful collection can still have held rows or unfinished synchronization. Completed children archive with permanent coverage and closed-run indexes. The Owner read `GET /api/v1/admin/granot-automation/runs/freshness` uses `requireApiSecret` and `requireRegistryOwnerActor` and reports ALL, Pool refresh and Pool discovery separately. [Freshness route](../../src/routes/granot-automation.routes.ts) · [Collector contract](../knowledge/services/granot-http-collector.md)
- New schema-3 actions use [`applyScheduledLeadChange`](../../src/services/granotHttpCollector/scheduledLeadChange.ts). It rechecks identity, source policy, desired state and revision in the transaction, using `applySynchronizeLeadOperation` and its post-commit finalizer. It records Observation and Decision evidence for committed work. Eligible already-current rows can catch up an owed Record Link or Form-to-Call sibling. [`resumeCapturedAutomationAction`](../../src/services/granotLifecycle/automationApply.ts) handles retained receipt-based actions. For those actions, keep the original receipt, operation ID and capture time. A priority change can nominate a deduplicated [Outreach refresh](../../src/services/granotHttpCollector/estimatesOutreachRefresh.ts). [Automation apply](../knowledge/granot-lifecycle/automation-apply.md)

## Webhook capture and lifecycle processing

[`requireGranotWebhookSecret`](../../src/middleware/requireGranotWebhookSecret.ts) checks `GRANOT_WEBHOOK_SECRET` against `x-api-secret` in the header or JSON body. When both are supplied, both must match. It strips both before capture. Authenticated capture calls [`captureGranotLifecycleWebhookReceipt`](../../src/services/granotLifecycle/capture.ts), persists a Mongo `granot_webhook_receipts` record, attempts a wake-up, then returns HTTP 202 with the receipt ID. The [queue configuration](../../src/config/domain/granotWebhook.ts) defaults to `granot-lifecycle-events` on Vercel Production and `granot-lifecycle-events-dev` elsewhere, with a topic override. Capture failure returns 503. If queue publication fails after the write, the receipt remains for cron. The 202 proves capture. Check the receipt's Decision for the eventual Lead outcome. [Capture contract](../knowledge/granot-lifecycle/capture.md)

[`drainer.ts`](../../src/services/granotLifecycle/drainer.ts) claims due `pending` and `retry_scheduled` receipts or expired `claimed` receipts, fences each attempt by lease, and calls [`granotObservationProcessor.process`](../../src/services/granotLifecycle/processor.ts). The processor normalizes evidence, evaluates source and identity, plans the desired state and persists a Decision. Depending on the gates it can execute `synchronizeLeadFromGranot`. Its other two effects, creating a Form Lead and opening a Booking intake case, have had no live input since December 30, 2026: `lead_created` and booking webhooks are only stored, and a Booked row from the browser extension only updates its lead ([overview](../knowledge/lead-lifecycle/booking-intake.md)). A `pending_match` follows the immutable capture-time schedule until the 24-hour match window closes. Technical failures back off and reach `dead_letter` at attempt 10. [Drainer and retries](../knowledge/granot-lifecycle/drainer.md) · [Processor](../knowledge/granot-lifecycle/processor.md)

## Lead field gates

- Live writes require processing and Lead write flags, activation and reviewed source-policy gates. The code defaults to processing enabled, shadow mode enabled and effect flags disabled. Check [runtime flags](../../src/config/domain/granotLifecycle.ts) and [source policy](../knowledge/granot-lifecycle/source-policy.md). The command checks revision, Record Link and Job Number conflicts and the temporal winner ordered by `captured_at` then Observation ID. An older event cannot overwrite a newer accepted state.
- [`leadDesiredState.ts`](../../src/services/granotLifecycle/leadDesiredState.ts) can fill an empty Job Number, update valid `granot_priority`, and set a receiver from a resolved active Agent when receiver precedence allows it. An Owner's manual receiver is protected. Priorities 1 and 5 enable `quoted: true`, Granot contact snapshot and broad move enrichment. An eligible Call Lead can also receive `move_date` with any valid priority when the match permits it. Duplicate Form Leads are ineligible and Bad Form Leads are priority-only. Call matching uses active Record Link, same-source equivalent Job Number, then same-source phone, with duplicate Calls excluded for the phone match.
- Granot's contact goes into `granot_contact_snapshot`. [`authorizedDesiredState.ts`](../../src/services/granotLifecycle/authorizedDesiredState.ts) defines the exact Lead write allowlist. Booking and Cancellation fields, CPL, source and ingested contact are outside it. Priority 5 can enrich a Lead and actual Booked or Release evidence can route to Owner intake. Official Booking and Cancellation updates go through the [Booking and Cancellation commands](../knowledge/lead-lifecycle/bookings-and-cancellations.md). The [Lead effects reference](../knowledge/lead-lifecycle/granot-effects.md) maps Form-to-Call mirroring and downstream effects.

## Diagnose, recover and prove locally

1. Compare collection freshness against the scheduled lane and check synchronization progress separately. Automation heartbeat recovers durable scheduled work using its saved lease, approval and expiry. Recollect if fresh evidence is needed. Preserve the original plan clock and selection during recovery.
2. For webhook or legacy receipt work, use Owner `GET /api/v1/admin/granot-lifecycle/operations/health` and the authorized lifecycle projections. [`v1.routes.ts`](../../src/routes/v1.routes.ts) applies API-secret auth and [`granot-lifecycle-admin.routes.ts`](../../src/routes/granot-lifecycle-admin.routes.ts) enforces the Owner gate for `POST /api/v1/admin/granot-lifecycle/receipts/:id/requeue`. It accepts `{ reason }` for a `dead_letter` receipt. `requeueDeadLetterReceipt` resets the technical budget and makes the receipt due again while preserving its evidence, capture clock and match history. [Health and logs](../knowledge/granot-lifecycle/observability.md) · [Authorized projections](../knowledge/granot-lifecycle/projections.md)
3. Use [`CLOUD_AGENTS.md`](../../CLOUD_AGENTS.md) for `pnpm dev` and `pnpm dev:identity` before a scoped local API write. The [local `vantage granot trace` runbook](granot.md) documents a read-only single-action trace on `rs0` and its synthetic fixture. Use the stored checkpoint and linked Decision when a scheduled action already went through direct apply. Use [the archived evidence runbook](../knowledge/granot-lifecycle/storage-retention-operations.md) when hot history has retired.
4. Focused source tests include [`granot-webhook.routes.test.ts`](../../src/routes/granot-webhook.routes.test.ts), [`granot-lifecycle-cron.routes.test.ts`](../../src/routes/granot-lifecycle-cron.routes.test.ts), [`granot-lifecycle-consumer.test.ts`](../../api/queues/granot-lifecycle-consumer.test.ts) and [`estimatesCron.test.ts`](../../src/services/granotHttpCollector/estimatesCron.test.ts). For transaction proof, use `pnpm test:granot-lifecycle:replica` under the [runner's `TEST_MODE` and disposable replica contract](../../ops/test-granot-lifecycle-replica.ts). Its default `csi01` at `127.0.0.1:27189` differs from the local trace fixture's `rs0` on port 27017.
