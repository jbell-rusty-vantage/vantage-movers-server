---
okf_version: "0.2"
title: Vantage main server documents
description: Every document in this repository, grouped by what it answers.
---

# Vantage main server documents

- **How leads, calls, Granot and bookings work today:** [How it works now](knowledge/lead-lifecycle/README.md#how-it-works-now).
- **Find code for a question:** the "Find it fast" table in [AGENTS.md](../AGENTS.md), then the [workflow map](operations/implementation-map.md).
- **Something is broken:** [operate the server](operations/README.md).
- **Rules the Owner has set:** [Owner directives](operations/owner-directives.md). **Words:** [glossary](operations/shared-glossary.md).
- **What to work on next:** [NEXT-SESSION](operations/NEXT-SESSION.md).

Search front matter with `pnpm okf:query` (`--type Service`, `--tag`, `--status`, `--stale`). `current` means the whole page was checked against the code. `draft` means it has not been checked end to end: confirm a detail in the code before you rely on it.

## Leads and bookings

| Path | Description |
| --- | --- |
| [lead-lifecycle/README.md](knowledge/lead-lifecycle/README.md) | **Start here.** How it works now, which record goes to which tab, and the locked Owner rules. |
| [lead-lifecycle/booking-intake.md](knowledge/lead-lifecycle/booking-intake.md) | **Start here for bookings.** Every way a booking gets in and what it writes, what is waiting on whom, To finish and No action, job identity, booking source, later edits, and decisions D1 to D8. |
| [lead-lifecycle/form-leads.md](knowledge/lead-lifecycle/form-leads.md) | Every Form minting path, normalization, source and granularity, CPL at creation, updates and deletion. |
| [lead-lifecycle/call-leads.md](knowledge/lead-lifecycle/call-leads.md) | RingCentral-only Call minting, the 120-second rule, final result and watermark, preserved and Best Relocation admissions, updates and deletion. |
| [lead-lifecycle/duplicates-and-form-fill.md](knowledge/lead-lifecycle/duplicates-and-form-fill.md) | Form duplicate rule, 90-day Call repeat, Form Fill, and how each flag routes and bills. |
| [lead-lifecycle/bad-leads.md](knowledge/lead-lifecycle/bad-leads.md) | Every path to Bad Form Leads and Bad Call Leads, the overnight missed call, and reversal. |
| [lead-lifecycle/granot-effects.md](knowledge/lead-lifecycle/granot-effects.md) | Everything Granot writes on a Lead: job, priority, receiver, Record Links and the Form→Call sibling mirror. |
| [lead-lifecycle/form-call-siblings.md](knowledge/lead-lifecycle/form-call-siblings.md) | Form–Call sibling pair and the second Granot job: the shared same-customer rule, intake pair card, Move to the original Form, `booked_via` on Duplicate Calls, and why deposits never double. |
| [lead-lifecycle/owner-booking-workbook.md](knowledge/lead-lifecycle/owner-booking-workbook.md) | The Owner's hand-made booking workbook (Booked Deal Form Responses): copies, tabs, how it differs from Master Booked, and how to cross-check beyond the daily Compare. |
| [lead-lifecycle/bookings-and-cancellations.md](knowledge/lead-lifecycle/bookings-and-cancellations.md) | How a Lead becomes booked or cancelled, leadless and referral Bookings, and the cancellation mirror. |
| [lead-lifecycle/reporting-and-sheets.md](knowledge/lead-lifecycle/reporting-and-sheets.md) | The complete routing table (tab, billable, CPL), tab moves, stale-row removal, tombstones and managed cells. |
| [lead-lifecycle/downstream-consumers.md](knowledge/lead-lifecycle/downstream-consumers.md) | What each state means to the Desk, Pool, Daily Operations, Insights, Numbers and the Job Number timeline. |
| [lead-lifecycle/open-questions.md](knowledge/lead-lifecycle/open-questions.md) | Choices the code makes that no Owner rule covers. |
| [call-lead-billing.md](call-lead-billing.md) | What makes a call billable, and the closed Best Relocation exceptions. |

## Services

| Path | Description |
| --- | --- |
| [ringcentral-call-lead-qualification.md](knowledge/services/ringcentral-call-lead-qualification.md) | Qualify one completed inbound RingCentral call (120s total elapsed, answer optional) through shared ingest. |
| [operations-registry.md](knowledge/services/operations-registry.md) | Catalog, source, CPL, inbound-route, and Granot CRM source system of record. |
| [form-lead.md](knowledge/services/form-lead.md) | Create, update, and delete Form Leads, including duplicates, CRM Posting, and Sheet Sync. |
| [call-lead.md](knowledge/services/call-lead.md) | RingCentral-only Call Lead creation; saved queue qualification gates billing, Form siblings and Calls rows. |
| [sales-outreach-desk.md](knowledge/services/sales-outreach-desk.md) | Sales Outreach Desk (sod-v1). [Callbacks and priority changes](knowledge/services/sales-outreach-desk.md#callback-completion-and-priority-changes-december-18-2026), Desk roles, configuration, admission, Pool, evidence, commands, live hints, goals, binder and weekly performance. |
| [sales-intelligence-live.md](knowledge/services/sales-intelligence-live.md) | Owner-only SSE of committed Numbers and RingCentral Accounts changes from a Mongo change stream; topic slugs only. |
| [sales-intelligence-nudges.md](knowledge/services/sales-intelligence-nudges.md) | RingCentral Accounts messages: the Owner's own `review_context` text to one directory User by Team Messaging or pager; single attempt, receipt-only repair, unknown delivery never resent. |
| [sales-intelligence-rep-identity.md](knowledge/services/sales-intelligence-rep-identity.md) | Rep Identity Links: directory proposals, temporal account-scoped resolution, and the Owner's Accounts connect/change/disconnect (reviewed at once; successor intervals). |
| [sales-intelligence-foundation.md](knowledge/services/sales-intelligence-foundation.md) | Shared CSI contracts, Owner boundary, durable jobs with the retired-stage fence, policy/settings, Call activity retention, crons and queue for the retained Numbers and RingCentral Accounts surface. |
| [number-activity-capture.md](knowledge/services/number-activity-capture.md) | CSI-02 all-direction Call Interaction projection from webhook parties and Detailed Call Log, account-scoped identity, reconcile cursor/lease, quarantine, Call Log Sync, nightly sweep, and the All Numbers call summary (calls, last call, Waiting on us) recomputed from the calls; only downstream job is the number's `lead_link` recompute. |
| [sales-intelligence-webhook-fanout.md](knowledge/services/sales-intelligence-webhook-fanout.md) | CSI-03 durable webhook fan-out: deduplicated capture-projection job per stored receipt, receipt watermark recovery, capture worker, queue consumer (retired stages terminalized), Call Log refresh on hang-up and the all-direction subscription lifecycle. |
| [number-activity-reads.md](knowledge/services/number-activity-reads.md) | **Start here for All Numbers + Accounts.** Owner-only All Numbers list/detail/lead search and pin/unlink, the number's lead link (candidates, newest wins, Owner pin, exclusions, triggers), Accounts, Owner coverage, directory snapshot sync, the MCP history reads and the v2 migrate/cleanup scripts. |
| [extension-users.md](knowledge/services/extension-users.md) | Owner-only Admin Dashboard create, list, edit, and delete for Extension User email, password, and roles[]. Leftover Employee dual-reads as Sales plus Customer Service; credential or roles change increments access-token token_version. |
| [enrichment.md](knowledge/services/enrichment.md) | Preview and sync Granot Follow Up rows onto Call Leads. |
| [bookings.md](knowledge/services/bookings.md) | Booked Lead create/update/delete, from-source, referral, leadless, Owner backfill, job digits, booking source, and booking-chain sync. |
| [booking-compare.md](knowledge/services/booking-compare.md) | Booking Compare and Conflicts: the daily read-only run (Owner workbook vs Vantage bookings vs Granot), its switches, state and result, the `booking_conflicts` model and "Keep as is", and the classifier's matching, kinds and expected sides. |
| [booked-call-lead-reconciliation.md](knowledge/services/booked-call-lead-reconciliation.md) | Refresh Call Leads and bookings from Granot Booked Jobs rows. |
| [cancelled-lead.md](knowledge/services/cancelled-lead.md) | Cancelled Lead CRUD for every booking kind, refund or cancellation (`kind`), booking resolve, snapshots, and cancellation-chain sync. |
| [cancellation-mirror.md](knowledge/services/cancellation-mirror.md) | Stamp or clear `cancelled` on the source lead after a cancellation. |
| [customer.md](knowledge/services/customer.md) | Customer CRUD and booking-time upsert from lead or contact. |
| [agent-allocation.md](knowledge/services/agent-allocation.md) | Binder splits, catalog resolve, primary agent, and cancellation snapshot. |
| [sheet-sync.md](knowledge/services/sheet-sync.md) | Write-behind outbox, queue wake-up, drainer, and sheet-sync modes. |
| [systems-capacity.md](knowledge/services/systems-capacity.md) | **Start here for the Systems tab.** Owner-edited locations list (Change history) and live database / Master Sheet capacity with "time until full" from a daily snapshot cron. |
| [google-sheets.md](knowledge/services/google-sheets.md) | Tab routing, projections, upsert/delete, and master vs source writes. |
| [domain-commands.md](knowledge/services/domain-commands.md) | Transaction-owning command executor, adapters, and append-only EntityChange. |
| [form-lead-search.md](knowledge/services/form-lead-search.md) | Scored Form Lead identity search, ambiguity, and duplicate quarantine. |
| [call-lead-search.md](knowledge/services/call-lead-search.md) | OR-based Call Lead lookup and summaries. |
| [lead-browse.md](knowledge/services/lead-browse.md) | Extension GET browse, pagination, and attachment chips. |
| [admin-search.md](knowledge/services/admin-search.md) | Global admin free-text search across the four Lead/Booking/Cancellation resources (production only). |
| [analytics.md](knowledge/services/analytics.md) | The two remaining admin analytics reads: summary (daily Owner report) and overview (Today › Money). The other reports were retired 2026-12-18. |
| [insights.md](knowledge/services/insights.md) | **Start here for Insights › Analytics.** Period vs comparison, rankings with rank change, Reviews, the Desk's lead cost per rep, the live daily lead spend and Today’s Finance tab. Pricing uses the live lead-cost schedule. |
| [catalog.md](knowledge/services/catalog.md) | Agents/merchants read facade; mutations go through Operations Registry. |
| [testimonial.md](knowledge/services/testimonial.md) | Read-only public and admin testimonials; ingest stays in helpers and ops scripts. |
| [granot-http-collector.md](knowledge/services/granot-http-collector.md) | Scheduled Estimates and Priority Pool collection, retries and freshness. |
| [job-number-timeline.md](knowledge/services/job-number-timeline.md) | Owner-only typed Job Number chain; production module `src/services/jobNumberTimeline/`, not Granot lifecycle projections. |
| [lead-messaging.md](knowledge/services/lead-messaging.md) | Persist and dispatch outbound confirmation SMS for public Form Leads and Granot create-if-missing Leads. |
| [daily-operations.md](knowledge/services/daily-operations.md) | [Owner Today summary](knowledge/services/daily-operations.md#owner-today-summary-today-t1-december-2026), New York comparisons and outstanding callbacks. The Owner and Manager board uses a shared 60-second read view. The former live endpoint returns 204. |
| [employee-bookings.md](knowledge/services/employee-bookings.md) | Public employee booking submit with auto-match, plus Owner booking-lead reconciliation cases. |
| [tariff.md](knowledge/services/tariff.md) | Append-only tariff adjustment rows to TARIFF_SHEET_ID / Master. Carrier is the resolved Moving Carrier name and DOT. |
| [capture.md](knowledge/granot-lifecycle/capture.md) | Webhook and channel-neutral receipt capture; `{ receipt_id }` wake-up. |
| [extension-apply.md](knowledge/granot-lifecycle/extension-apply.md) | Owner extension apply items, receipt capture, and claim/process. |
| [automation-apply.md](knowledge/granot-lifecycle/automation-apply.md) | Owner-approved HTTP automation receipt apply. |
| [normalization.md](knowledge/granot-lifecycle/normalization.md) | One Observation per receipt; exact vocabulary; no matching or effects. |
| [source-policy.md](knowledge/granot-lifecycle/source-policy.md) | Fail-closed Registry policy and effect-gate snapshot; no effects. |
| [identity.md](knowledge/granot-lifecycle/identity.md) | Source-scoped Form/Call identity; read-only; consumed by the processor. |
| [desired-state.md](knowledge/granot-lifecycle/desired-state.md) | Desired-state planner and temporal compare; plans only, no writes. |
| [processor.md](knowledge/granot-lifecycle/processor.md) | Channel-neutral orchestration; no official Booking/Cancellation writes. |
| [drainer.md](knowledge/granot-lifecycle/drainer.md) | Fenced claim/lease, queue/cron drain, dead letter, Owner requeue. |
| [revisions.md](knowledge/granot-lifecycle/revisions.md) | Aggregate revision CAS and Lead provenance storage fields. |
| [booking-reconciliation.md](knowledge/granot-lifecycle/booking-reconciliation.md) | To finish cases: open/refresh, saved lead, Owner confirm, update, Referral, cancel and No action. |
| [release-reconciliation.md](knowledge/granot-lifecycle/release-reconciliation.md) | Release cases are retired: where Release evidence goes now. |
| [projections.md](knowledge/granot-lifecycle/projections.md) | Masked Admin case/job/lead reads plus Owner-only creating-observation; reads never invoke mutations. |
| [observability.md](knowledge/granot-lifecycle/observability.md) | Lifecycle events as structured logs, closed metric labels, bounded `granot_lifecycle_health_state` counters and the health projection. |
| [cloud-storage.md](knowledge/services/cloud-storage.md) | One contract for every Google Cloud Storage interaction: create-only `put` with read-back (generation plus SHA-256), `readVerified`, named holds, conditional expiry, `deleteIfGeneration`, `list`; Mongo runtime configuration; call-site inventory and migration order. Module only, no caller migrated yet. |
| [mongodb-backup.md](knowledge/services/mongodb-backup.md) | Atlas backs up the database. Restore proof and how to restore. |

## Granot and Outreach

| Path | Description |
| --- | --- |
| [sales-outreach-lifecycle.md](knowledge/sales-outreach-lifecycle.md) | How the outreach lifecycle works as deployed 2026-10-06: Lead sources, eligibility, policy decision, the four kinds of review, intake / automatic expansion admission / dated runs; the cadence clock and status ladder (`due` + unverified, narrowed `pending`, `coverage_wait`); call and SMS hops with latencies, association reasons, count scopes, coverage and freshness tolerances, the RingCentral subscription token rule; vocabulary; crons and job dedupe keys; daily `desk-state` checks, commands, Owner PATCH, rollback (R0); decisions and limits. |
| [granot-priorities-and-rep-desk.md](knowledge/granot-priorities-and-rep-desk.md) | What each Granot priority code means to the Owner. |
| [estimates-in-process-update.md](knowledge/estimates-in-process-update.md) | What a scheduled Granot run asks for, what each column becomes, and what a matched lead receives. |

## Reference

| Path | Description |
| --- | --- |
| [environment.md](knowledge/environment.md) | Every environment variable the server reads, by module. Values are never stored. |
| [validated-retirement.md](knowledge/validated-retirement.md) | The Owner's rule for moving used records out of MongoDB, and where each collection stands. |
| [quality-checkpoints.md](quality-checkpoints.md) | The local quality checkpoints for Claude Code, Cursor and Codex. |

## Operations

| Path | Description |
| --- | --- |
| [operations/README.md](operations/README.md) | **Start here when something is broken.** Symptom to workflow, evidence and proof. |
| [operations/implementation-map.md](operations/implementation-map.md) | Each workflow from route to service to test. |
| [operations/lead-to-booking-code-map.md](operations/lead-to-booking-code-map.md) | Trace one lead from arrival to its booking. |
| [operations/granot-ingress-code-map.md](operations/granot-ingress-code-map.md) | Granot's webhooks (off), scheduled runs, queues and recovery. |
| [operations/sheet-sync-code-map.md](operations/sheet-sync-code-map.md), [sheet-sync.md](operations/sheet-sync.md) | Sheet Sync: the code, then the runbook. |
| [operations/granot.md](operations/granot.md) | Trace one scheduled Granot action on a local replica. |
| [operations/document-retirement-code-map.md](operations/document-retirement-code-map.md) | Moving used records to Cloud Storage: timers, checks and recovery. |
| [operations/grouped-workspaces.md](operations/grouped-workspaces.md) | API contracts for Admin's grouped workspaces. |
| [operations/ATLAS-MANUAL-COMPACTION.md](operations/ATLAS-MANUAL-COMPACTION.md) | When to propose compacting Atlas, and when to stop. |
| [operations/VALIDATED-RETIREMENT-PROPOSALS-2026-11-23.md](operations/VALIDATED-RETIREMENT-PROPOSALS-2026-11-23.md) | The measurements and proofs behind each retirement rule. |
| [operations/CLOUD-SESSIONS.md](operations/CLOUD-SESSIONS.md) | Run a session in the cloud. |

## Retired features and finished work

Nothing in `src/` implements these. Their last documents are in git history: browse [`docs/` as it was on December 29, 2026](https://github.com/jbell-rusty-vantage/vantage-movers-server/tree/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs), or run `git log --all --oneline -- '**/<file name>'`.

| Retired | When |
| --- | --- |
| Lead Conversations, transcription, server AI analysis, move assessment, the first Outreach planner, the historical database, Operational Events, the Admin audit log | October 2026 |
| Number to Lead attachments, replaced by the [lead link](knowledge/services/number-activity-reads.md) | October 2026 |
| Best Relocation external import | November 4, 2026 |
| Custom reports, and Granot runs started from the dashboard | November 18, 2026 |
| Google Cloud database backup, replaced by [Atlas](knowledge/services/mongodb-backup.md) | December 11, 2026 |
| Release cases, attaching RingCentral calls to Granot-created Calls, insight reports | December 29, 2026 |

Finished work whose records were removed on December 29, 2026: the November capacity review, the Granot, Sheet Sync, Sales Intelligence and Outreach release records, the Granot frequency change, the Best Relocation reconciliation and the November lead coverage audit.
