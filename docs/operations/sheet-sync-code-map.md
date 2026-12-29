---
type: Reference
title: Sheet Sync implementation map
description: From Lead, Booking and Cancellation writes through the sheet outbox, Vercel wake-ups, Google Sheets delivery and operator verification.
status: active
tags: [sheet-sync, google-sheets, queues, bookings]
---

# Sheet Sync implementation map

Start with the [operator runbook](sheet-sync.md) for a stalled job or workbook mismatch. Use the [Sheet Sync service contract](../knowledge/services/sheet-sync.md) for delivery and recovery rules and the [Google Sheets contract](../knowledge/services/google-sheets.md) for row eligibility, headers and tab topology.

## From a write to a row

| Stage | Entry point and implementation |
| --- | --- |
| Domain write | [Booking commands](../../src/services/domainCommands/bookings.ts), [existing-write adapters](../../src/services/domainCommands/existingWrites.ts) and [RingCentral final result](../../src/services/domainCommands/ringcentralFinalResult.ts) hand durable effects to the [Sheet Sync coordinator](../../src/services/sheetSync/sheetSyncCoordinator.ts). In queued mode `persistSheetSyncIntent` runs inside the Mongo transaction and `finalizeSheetSync` publishes after commit. The coordinator also dispatches the legacy direct path and handles disabled mode. [Configuration](../../src/config/domain/sheetSync.ts) selects the mode and defaults to legacy when unset. |
| Durable job | [Outbox](../../src/services/sheetSync/sheetSyncOutbox.service.ts) owns `enqueueSheetSyncJob` and `enqueueSheetSyncTombstone`. [Job kinds](../../src/services/sheetSync/sheetSyncJobs.ts) identify source Lead, Booking chain, Booking-only and Cancellation chain work. Coalescing retains the pending delivery obligation. Tombstones retain prior targets after source deletion. |
| Wake and recover | [Queue publisher](../../src/services/sheetSync/sheetSyncQueue.service.ts) sends a wake-up on `sheet-sync-events` in production, with the default `-dev` suffix elsewhere. [Vercel triggers](../../vercel.json) route `sheet-sync-events*` to [the consumer](../../api/queues/sheet-sync-consumer.ts) and run `/api/cron/sheet-sync-drain` every five minutes. [The cron route](../../src/routes/sheet-sync-cron.routes.ts) checks cron auth. Queue and cron both call `runSheetSyncDrain`. |
| Claim and plan | [`runSheetSyncDrain`](../../src/services/sheetSync/drainer/runSheetSyncDrain.ts) coordinates the run, lease, due claims, stale reclaim, outcomes and retries. [`planJobWrites`](../../src/services/sheetSync/drainer/jobPlanner.ts) reloads current Mongo state and expands destinations and stale removals. [Reporting targets](../../src/services/googleSheets/leadReportingTargets.ts) choose the Lead's tab. [Projections](../../src/services/googleSheets/projections) produce row values. |
| Deliver and persist | [`writeBatchedTargets`](../../src/services/sheetSync/drainer/batchWriter.ts) completes upserts before dependent deletes and uses [`buildTabRowMap`](../../src/services/sheetSync/drainer/tabRowMap.ts) for identity by Mongo ID. [`createDeliverySheetsClient`](../../src/services/sheetSync/drainer/deliveryRequests.ts) checks quota, time, lease and topology at the provider request boundary. An unconfirmed structural write defers unresolved work. A later drain rereads workbook identity before repeating an append or removal. The drainer's `persistDocSheetSync` stores confirmed document metadata. |
| Legacy direct delivery | [`runFullSheetSyncProcess`](../../src/services/sheetSync/sheetSyncCoordinator.ts) dispatches to [source lookup](../../src/services/sheetSync/sheetSyncSourceLookup.ts). [Google Sheets service](../../src/services/googleSheets/googleSheets.service.ts) uses single-row upserts and deletions with the same reporting rules. Before a tab rename or migration, read the [writer fence contract](../knowledge/services/google-sheets.md#temporary-writer-fence). |

Master Leads contains Forms, Duplicate Forms, Bad Form Leads, Calls, Duplicate Calls and Bad Call Leads. Master Booked contains Booked Deals and Cancelled Deals. See [lead classifications](../knowledge/services/google-sheets.md#lead-classifications-and-stable-targets) for eligibility and [Master versus Source Company Sheets](../knowledge/services/google-sheets.md#master-and-source-company-sheets) for optional dual writes. The legacy external tracker ingestion is retired. [Command origin gate](../../src/services/domainCommands/idempotency.ts)

## Trace the exact job or confirm the row

The Owner dashboard uses [POST /sheet-sync/verify](grouped-workspaces.md#systems) for linked row and field checks. The sanitized queue also supports stuck processing jobs.

- Under `/api/v1/admin/sheet-sync`, `GET /health`, `/jobs`, `/runs` and `/runs/:id` show Mongo job and attempt evidence. `POST /retry` requeues jobs and starts a drain. `POST /contains` is the Owner-only read-only workbook membership check with up to 25 IDs. [Routes and authorization](../../src/routes/v1.routes.ts) · [Admin retry and inspection](../../src/services/admin/adminSheetSync.service.ts) · [Sheet Contains](../../src/services/googleSheets/sheetContains.ts)
- Dashboard reads (signed Owner or Admin, `requireRegistryReadActor`, all redacted): `GET /record-status` (one record's newest or active job), `GET /job-status?ids=` (up to 10 job ids a save named; retired ids in `missing`) and `GET /queue` (the read-only Sheet queue tab). A signed dashboard write names its jobs in a top-level `sheet_sync` field: [collector](../../src/services/sheetSync/saveSheetSyncCollector.ts) · [middleware](../../src/services/sheetSync/saveSheetSyncReceipt.ts). See the runbook's "Save receipts" and "Sheet queue tab".
- Trace by **SheetSyncJob `_id`**. Attempts link through `job_id` and `run_id`. A completed run describes the invocation. Confirm membership separately using the workbook. The read-only local CLI and the two-direction placement check are in the [operator runbook](sheet-sync.md). [Job model](../../src/models/SheetSyncJob.ts) · [Attempt model](../../src/models/SheetSyncAttempt.ts) · [Run model](../../src/models/SheetSyncRun.ts) · [`planExpectedSheetTabs`](../../src/services/googleSheets/expectedSheetTabs.ts)
- Use `pnpm vantage -- test sheet-sync --suite fast --json` for offline behavior, including [uncertain structural delivery](../../src/services/sheetSync/drainer/deliveryRecovery.test.ts). Use `pnpm vantage -- test sheet-sync --suite replica --json` after satisfying the [dedicated loopback replica prerequisites](sheet-sync.md#reproduce-interrupted-delivery-safely). [Replica harness](../../ops/sheet-sync-recovery/replica.ts)
