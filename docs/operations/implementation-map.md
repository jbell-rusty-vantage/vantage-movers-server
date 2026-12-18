---
type: Reference
title: Main server workflow implementation map
description: Routes, queues, application services and proof paths for Form Leads, Call Leads, Bookings, Granot, Google Cloud Storage retirement and Master Sheets.
status: active
tags: [lead-lifecycle, bookings, granot, retirement, gcs, sheet-sync, queues]
---

# Main server workflow implementation map

Use these maps to trace the code that runs today. Each map links to the service contracts and runbooks for business rules, operational diagnostics and local proof.

| Workflow | Start here |
| --- | --- |
| Form Lead or Call Lead through Booking | [Lead-to-Booking code map](lead-to-booking-code-map.md) for web form and RingCentral ingress, identity and attribution, official Booking creation and retry paths. |
| Granot scheduled automation and webhooks | [Granot ingress code map](granot-ingress-code-map.md) for cron admission, collection, lead updates, webhook receipts and lifecycle recovery. |
| MongoDB collection document retirement and Google Cloud Storage | [Document retirement code map](document-retirement-code-map.md) for policy, timers, archive verification, guarded deletion and recovery. |
| Google Sheets and Sheet Sync | [Sheet Sync code map](sheet-sync-code-map.md) for outbox, queue and cron, row routing, provider retry and independent delivery verification. |

## Admin dashboard upgrade (December 2026)

The Harbor Blue Admin upgrade (`vantage-admin` branch `feat/admin-harbor-blue-upgrade`) relies on these reads, receipts and refusals. Each row names the route, its handler and guard, the service, and the contract that documents it.

| Feature | Route, handler and guard | Service and contract |
| --- | --- | --- |
| Save receipt on every signed dashboard write | Any `POST`/`PATCH`/`PUT`/`DELETE` under `/api/v1/` with the Admin actor header answers with a top-level `sheet_sync: { mode, jobs }`. Deletes add it only with `?sheet_receipt=true`. | The outbox enqueue functions record each job into [`saveSheetSyncCollector.ts`](../../src/services/sheetSync/saveSheetSyncCollector.ts); [`saveSheetSyncReceipt.ts`](../../src/services/sheetSync/saveSheetSyncReceipt.ts) is the middleware, mounted in [`app.ts`](../../src/app.ts). [Runbook, "Save receipts"](sheet-sync.md) |
| Receipt status by job id | `GET /api/v1/admin/sheet-sync/job-status?ids=` (at most 10; unknown or retired ids come back in `missing`). `handleSheetSyncJobStatus` in [`v1.routes.ts`](../../src/routes/v1.routes.ts), guard `requireRegistryReadActor` (signed Owner or Admin, or an extension Owner). | `getSheetSyncJobStatuses` in [`adminSheetSync.service.ts`](../../src/services/admin/adminSheetSync.service.ts). [Runbook](sheet-sync.md) |
| Receipt status by record | `GET /api/v1/admin/sheet-sync/record-status?entity_model=&entity_id=`, `handleSheetSyncRecordStatus`, same guard. | `getRecordSheetStatus`, same service. |
| Sheet queue tab (read-only) | `GET /api/v1/admin/sheet-sync/queue?view=awaiting\|failed\|synced&page=&limit=`, `handleSheetSyncQueue`, same guard. Never returns error text, lease owner, tombstone, coalescing key or spreadsheet ID. | `getSheetSyncQueue`, same service; the sort walks the `{status, due_at, priority, createdAt}` index backwards. [Runbook, "Sheet queue tab"](sheet-sync.md). The older raw `health`, `jobs` and `runs` routes have no actor gate: S1 of the security upgrade. |
| Book lead refuses instead of overwriting | `POST /api/v1/booked-leads/from-source` with `require_unbooked_lead: true` answers 409 with `reason` (`lead_cancelled`, `lead_already_booked`, `duplicate_lead`, `job_number_taken`) and `existing_booking_id`. A changed job number needs `job_no_override_reason` (10–500 characters). | `assertLeadBookableForNewBooking` in [`newBookingGuard.ts`](../../src/services/bookings/newBookingGuard.ts); `requiredJobNoOverrideReason` in `bookedLeadFromSource.service.ts`; replay in `replayedFromSourceBooking` ([`existingWrites.ts`](../../src/services/domainCommands/existingWrites.ts)). BookedLead's collection is `booked_leads`. [Bookings contract](../knowledge/services/bookings.md) |
| Repeat cancellation | `POST /api/v1/cancelled-leads` on an already-cancelled booking answers 409 with `code`, `booked_lead_id` and `existing_cancellation_id`. | `CancellationAlreadyRecordedError` in [`cancellationResolver.ts`](../../src/services/cancellations/cancellationResolver.ts). [Cancelled Lead contract](../knowledge/services/cancelled-lead.md) |
| Owner Today › Pulse totals | `GET /api/v1/admin/today/summary`, Owner only (`requireRegistryOwnerActor`), in [`daily-operations-admin.routes.ts`](../../src/routes/daily-operations-admin.routes.ts). | `getTodaySummary` in [`todaySummary.ts`](../../src/services/today/todaySummary.ts): exact-time comparisons, spend, source rows, bookings per rep, callbacks due. [Daily Operations contract](../knowledge/services/daily-operations.md) |
| SMS freshness chip "Off hours" | Desk reads return `freshness.sms.state` `off_hours` (reason `outside_staffed_hours`) outside the 7:45 AM–8:30 PM poll window, unless a current mailbox's latest sync failed. | `smsFreshness` in [`freshness.ts`](../../src/services/salesOutreach/reads/freshness.ts). [Desk contract](../knowledge/services/sales-outreach-desk.md) |

The [Express app](../../src/app.ts) mounts route modules. [Vercel configuration](../../vercel.json) defines scheduled paths and Queue triggers. Use the [operator workflow map](README.md) when starting from an incident and the [knowledge catalog](../index.md) for authoritative lifecycle and service contracts.

The separate `vantage-operations-server` repository owns transportation pricing and the live Mongo Health view. Its `docs/code-map.md` traces its routes and storage. This server owns the workflows above.
