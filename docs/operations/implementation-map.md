---
type: Reference
title: Main server workflow implementation map
description: Trace Today, Outreach, Leads, Bookings, Granot, Cloud Storage retirement and Master Sheets to routes, services and checks.
status: active
tags: [lead-lifecycle, bookings, granot, retirement, gcs, sheet-sync, queues, today, sales-outreach-desk]
---

# Main server workflow implementation map

**December 18 Admin integration.** [Workspace contracts and configuration](grouped-workspaces.md) cover linked field checks, Registry images, pending-case inventory and Insights. The separate optimization sequence and employee backend retirement remain unchanged.

Use these maps to trace the code that runs today. Each map links to the service contracts and runbooks for business rules, operational diagnostics and local proof.

| Workflow | Start here |
| --- | --- |
| Today Pulse, callbacks, assignment, Pool, binder or performance | [Today and Outreach](#today-callbacks-and-outreach-desk) with the [role and contract tests](#offline-checks-for-today-and-the-desk). |
| Form Lead or Call Lead through Booking | [Lead-to-Booking code map](lead-to-booking-code-map.md) for web form and RingCentral ingress, identity and attribution, official Booking creation and retry paths. |
| Booking intake: To finish, no-lead, Referral, backfill, job digits, booking source | [Booking intake overview](../knowledge/lead-lifecycle/booking-intake.md): every way in and what is waiting on whom. |
| Granot scheduled automation and webhooks | [Granot ingress code map](granot-ingress-code-map.md) for cron admission, collection, lead updates, webhook receipts and lifecycle recovery. |
| MongoDB collection document retirement and Google Cloud Storage | [Document retirement code map](document-retirement-code-map.md) for policy, timers, archive verification, guarded deletion and recovery. |
| Google Sheets and Sheet Sync | [Sheet Sync code map](sheet-sync-code-map.md) for outbox, queue and cron, row routing, provider retry and independent delivery verification. |

## Admin dashboard upgrade (December 2026)

Admin ships from `main`. The following rows cover the API dependencies of its record workspaces. For Today and Desk reads see [the current contracts](#today-callbacks-and-outreach-desk).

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

## Today, callbacks and Outreach Desk

### Owner Today and outstanding callbacks

[`daily-operations-admin.routes.ts`](../../src/routes/daily-operations-admin.routes.ts) requires `requireRegistryOwnerActor` for `GET /api/v1/admin/today/summary`. A Manager can read the Operations board but cannot read this summary. [`getTodaySummary` and `buildTodaySummary`](../../src/services/today/todaySummary.ts) return totals, spend, sources, rep bookings and callbacks due. Each section can independently be `unavailable`. A missing comparison stays null. The in-memory cache lasts 60 seconds for a healthy response and 15 seconds after any section fails.

`sameTimeYesterday` uses yesterday at the same New York wall-clock second. A nonexistent time during spring forward advances to the next hour before the final 24-hour fallback. Totals use event times before that instant, spend uses earlier minutes. The [Daily Operations contract](../knowledge/services/daily-operations.md#owner-today-summary-today-t1-december-2026) distinguishes those comparisons from the board and its hourly buckets.

`callbacksDueBefore` reads active callback plans with `appointment_at` before the start of tomorrow in New York, with **no lower date bound**. Its `sod_followup_active_unique` scan requests one beyond 2,000 and fails that section on excess. `countCallbacksDue` matches subject and plan ID against the projection. It needs a nonclosed subject and a `scheduled`, `open`, `pending` or `overdue` outcome. Missing, mismatched and fulfilled outcomes do not count. See [summary tests](../../src/services/today/todaySummary.test.ts) and [route denial tests](../../src/routes/daily-operations-admin.routes.test.ts).

### Callback lifecycle and priority changes

[`prepareSubjectEvaluation`](../../src/services/salesOutreach/evaluation/evaluateJob.ts) needs an uncapped evaluation, the active matching plan, `fulfilled` or `fulfilled_late`, confirmed unrestricted Call Log credit (`call:`) and call coverage through the credit time. `persistSubjectEvaluation` calls [`setCallbackFulfillment`](../../src/services/salesOutreach/evaluation/store.ts) in the projection transaction. It changes status and end time and increments revision. Pending or overdue work stays active. If a merge withdraws the credit, only the latest ended fulfilled plan can reopen, with an open, pending or overdue outcome. A successor prevents revival. [Replay inputs](../../src/services/salesOutreach/evaluation/inputs.ts) preserve the original interval. Follow [the service procedure](../knowledge/services/sales-outreach-desk.md#callback-completion-and-priority-changes-december-18-2026) for previously stored rows.

A nonterminal priority change keeps the appointment. A new routine period supersedes unmet routine calls and ends the old catch-up without a new miss. Earlier qualifying calls on that New York day still reduce the new quota. [Evaluation tests](../../src/services/salesOutreach/evaluation/evaluation.test.ts) cover closure, coverage, conflicts and lost credit. [Lifecycle tests](../../src/services/salesOutreach/engine/lifecycle.test.ts) cover priority changes.

### Role, identity and command boundaries

[Desk routes](../../src/routes/sales-outreach.routes.ts) use [`requireOutreachActor`](../../src/services/salesOutreach/auth.ts) and [`rolesWithCapability`](../../src/services/salesOutreach/permissions.ts). Below, paths without a prefix start at `/api/v1/admin/sales-outreach`. Owner, Manager and Rep are Desk roles. A generic Admin is not one. [Capabilities](../../src/services/salesOutreach/reads/capabilities.ts) advertise views and commands, while the server checks every request.

| Task | Route, source and limit |
| --- | --- |
| Team and My work | `GET /team` needs `team_reads`. `GET /rep-days` uses [goal rows](../../src/services/salesOutreach/reads/goals.ts) for a New York day, including frozen targets, confirmed and awaiting counts and capture coverage. Live overdue, calls due and texts due are distinct measures independent of the selected day. Null counts remain unknown. |
| Queue, Needs attention and Activity | [`GET /queue`](../../src/services/salesOutreach/reads/queue.ts) applies assignment, work state, filters, ordering and cursor before returning a page. `authorizedRows` rechecks Rep access. [`presentQueueRow`](../../src/services/salesOutreach/reads/present.ts) returns `job_no`, `job_pending`, `phone` and `priority_raw`. [`GET /outreach/:id`](../../src/services/salesOutreach/reads/detail.ts) takes a **subject ID**. `readOutreachDetail` uses subject display data and `priority.raw` with `priority.uncertain`. Zero is a code. Workflow alone cannot supply a missing priority. |
| Shared Pool | `queue_scope=pool` uses [`authorizedPoolWorks` and `poolQueueOverrides`](../../src/services/salesOutreach/pool/reads.ts) with current candidate facts, priority 9 and separate shared work. `getPoolAccess` and the current Lead receiver decide detail access. Without either entitlement a Rep gets 404. `sharedOnly` removes plans, assignment changes and private windows, and filters contact events to the current episode. See [Pool scope and known limits](../knowledge/services/sales-outreach-desk.md#priority-pool-amendment--october-14-2026). |
| Commands | `PATCH /outreach/:id/{callback,quoted-followup,assignment}` uses [current assignment checks](../../src/services/salesOutreach/commands/common.ts), [plan guards](../../src/services/salesOutreach/commands/plans.ts) and [assignment authority](../../src/services/salesOutreach/commands/assignment.ts). Owner and Manager may assign. Shared access grants no extra writes. Priority 9 rejects callback and Quoted planning. Reuse the `Idempotency-Key` only for the same intent. A reused key with a changed payload or a stale revision gives 409. |
| Booked binder | [`GET /rep-metrics`](../../src/services/salesOutreach/reads/repMetrics.ts) scopes Reps to self and requires Owner or Manager to select an agent. `repBinderWindows` computes Today and Monday through today in New York. `toRepMetricBooking` preserves the stored UTC calendar date. `composeOfficialBinder` sums the rep’s own official allocations in cents, excluding either cancellation indicator. Keep known amounts and disclose missing amounts or dates. Assigned potential is separate. [Rep metrics tests](../../src/services/salesOutreach/reads/repMetrics.test.ts) |
| Weekly results vs private reads | `GET /performance?week_start=YYYY-MM-DD` needs `team_reads` and [`readTeamPerformance`](../../src/services/salesOutreach/performance/read.ts) checks Owner or Manager. Manager attendance does not grant `configuration_read` or `configuration_edit` for `GET/PATCH /configuration`. Both are Owner-only. [`GET /api/v1/admin/insights/allocation-cost`](../../src/routes/insights-admin.routes.ts) uses `read(handler, true)` and `requireOwner` → `requireRegistryOwnerActor`. The Manager UI must issue neither private read. |

[Read schemas](../../src/validation/v1/salesOutreachReads.ts) · [Command schemas](../../src/validation/v1/salesOutreachCommands.ts) · [Weekly schema](../../src/validation/v1/salesOutreachPerformance.ts) · [Tracked DTO examples](../../src/services/salesOutreach/testSupport/dto-examples). Admin owns sign-in, record layout, filter controls, clipboard feedback and scroll. Its Desk hides Granot navigation. The separate full Leads record lookup remains outside this subject-detail contract.

### Offline checks for Today and the Desk

Run from the server root with installed dependencies. The bootstrap installs the in-memory sink. These tests require no operator command or live data.

```powershell
node --import tsx --import ./ops/test-setup.ts --test src/routes/daily-operations-admin.routes.test.ts src/services/today/todaySummary.test.ts
node --import tsx --import ./ops/test-setup.ts --test src/services/salesOutreach/evaluation/evaluation.test.ts src/services/salesOutreach/engine/lifecycle.test.ts src/services/salesOutreach/pool/policy.test.ts
node --import tsx --import ./ops/test-setup.ts --test src/services/salesOutreach/reads/detail.test.ts src/services/salesOutreach/reads/queue.test.ts src/services/salesOutreach/reads/repMetrics.test.ts src/services/salesOutreach/reads/goals.test.ts src/services/salesOutreach/performance/compose.test.ts
node --import tsx --import ./ops/test-setup.ts --test src/services/salesOutreach/permissions.test.ts src/routes/sales-outreach.reads.routes.test.ts src/routes/sales-outreach.commands.routes.test.ts src/routes/sales-outreach.queue.routes.test.ts src/routes/insights-admin.routes.test.ts
```

The [Express app](../../src/app.ts) mounts route modules. [Vercel configuration](../../vercel.json) defines scheduled paths and Queue triggers. Use the [operator workflow map](README.md) when starting from an incident and the [knowledge catalog](../index.md) for authoritative lifecycle and service contracts.

The separate `vantage-operations-server` repository owns transportation pricing and the live Mongo Health view. Its `docs/code-map.md` traces its routes and storage. This server owns the workflows above.
