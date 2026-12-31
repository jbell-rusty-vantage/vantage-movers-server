---
okf_version: "0.2"
type: Reference
title: How a scheduled Granot run reads and applies Estimates
description: Verified Follow-Up Estimates collection, canonical identity planning, durable 90-day refresh, direct Lead apply and freshness. What the run posts to Granot, what each column becomes, and what a matched lead receives.
tags: [granot-lifecycle, sales-outreach-desk, automation]
status: draft
stale_after: 2027-01-13
resource: src/services/granotHttpCollector/
applies_to:
  - src/services/granotHttpCollector/index.ts
  - src/services/granotHttpCollector/estimatesInProcess.ts
  - src/services/granotHttpCollector/estimatesCollection.ts
  - src/services/granotHttpCollector/estimatesIdentityPlanning.ts
  - src/models/GranotEstimatesOpenDate.ts
  - src/services/granotHttpCollector/estimatesCron.ts
  - src/services/granotHttpCollector/runWorkflow.ts
  - src/services/granotHttpCollector/lifecycleStatement.ts
  - src/services/granotHttpCollector/scheduledLeadChange.ts
  - src/routes/granot-automation.routes.ts
  - src/routes/granot-automation-cron.routes.ts
  - src/models/GranotAutomationRun.ts
  - src/services/granotLifecycle/leadDesiredState.ts
  - src/services/granotLifecycle/identity.ts
  - src/services/salesOutreach/subjects/feed.ts
  - src/services/salesOutreach/contacts/receiverFill.ts
  - src/services/salesOutreach/engine/evaluate.ts
owners: [team:main-server]
sources:
  - id: owner
    resource: granot-priorities-and-rep-desk.md
    title: Owner read and priority meanings, 13 October 2026
  - id: collector
    resource: services/granot-http-collector.md
    title: The Leads and Advertising automation this cycle leaves in place
  - id: apply
    resource: granot-lifecycle/automation-apply.md
    title: Scheduled direct apply contract
generated:
  by: process:owner-instructions
  at: 2026-10-13T18:10:00Z
---

# How a scheduled Granot run reads and applies Estimates

Each run reads Granot's **Estimates in Process → Follow-Up Estimates** report, updates the leads it matches, and lets Outreach react. It never creates a lead or opens a booking case. For the schedule, retries, coverage and freshness, see the [collector](services/granot-http-collector.md).

## The cycle

Planning matches and classifies every row. A sealed plan is checksum-locked and contains only `update` actions: uniquely matched Leads whose canonical desired state has a real change. The cron actor's run is approved automatically. Each sealed action commits through `synchronizeLeadFromGranot` without a webhook receipt ([automation apply](granot-lifecycle/automation-apply.md)).

```
collectEstimatesInProcess
  → verify scope, selectors, pagination and totals
  → canonical normalization + Registry policy + identity planning
  → seal changed actions with provider response time (plan schema v2, lead_snapshot_apply)
  → applyScheduledLeadChange
  → synchronizeLeadFromGranot (Observation, Decision, Lead revision)
  → EntityChange
  → sales-outreach lead-change feed; a priority change also nominates a Desk refresh
```

Apply writes only through the Granot lifecycle commands. Unchanged, unmatched and ambiguous rows create no Observation, Decision or receipt.

## Read

Use the two-page login in `openGranotAuthenticatedSession` (cookie jar plus the session id). After the user POST lands on `mv~mainmenuwc~{session}~LOGIN`, open Estimates in Process. Do not request `mprep` on this operation.

**One login per wake-up (December 22, 2026).** The automation consumer wraps its runs in `withSharedGranotSession`: the first collection logs in, and every later run in the same wake-up reuses that session in memory, sending its requests through its own transport (lease checks, Pool request budget). A wake-up starts new runs for up to `GRANOT_WAKEUP_BUDGET_MS` (90 s), then continues on a fresh wake-up. Any collection error drops the session, so the next collection logs in again. Sessions are never persisted. Before this change each of the roughly 142 runs in a sweep logged in separately.

| Step | Request |
| --- | --- |
| Network Login | `GET /wc.dll?mp~NetLogonWc~VANTAGE`, then POST `LOGON_USER`, `PASSWORD` and `LOGON=Login`. Drop `SAVEPASS`. |
| User Login | POST `USERNAME`, `PASSWORD`, `LOGON=Login`. |
| Estimates form | `GET /wc.dll?mv~estprocesswc~{session}` |
| Follow-Up Estimates | POST `/wc.dll?mv~estprocessret~{session}` |

Set the posted names explicitly. A radio label that contains the word “to” must not be treated as the To date. That mistake posted a date into `STATUS` and returned All Estimates.

| Field | Value this cycle posts |
| --- | --- |
| `STATUS` | `V9` Follow-Up Estimates |
| `TYPEDTE` | `OPEN` Open Date. `from` / `to` on the run are `DATE1` / `DATE2`, real `MM/DD/YYYY`, `to >= from`. |
| `FUSTATUS` | `10` all priorities |
| `USER` | empty, all users |
| `DEPT` | `ALL` |
| `TYPE` | `V1` all move types |
| `SORT` | `V6` priority |

`STATUS=V15` (Today’s Recent 50 Estimates Priority 0) is a different query. This cycle does not post it. Booked Jobs on this form are not read. This cycle posts Follow-Up Estimates only, so every sealed action is `lead_snapshot_apply`. The statement must not carry `event_type: "Booked"`.

A queued run past its 24-hour expiry is retired as `expired` without a Granot request. Every slot covers the trailing 90 inclusive Open Dates in durable runs of at most seven days, plus older months with verified provider Open Date evidence. Open Date is not last-modified time; unknown older Leads require discovery backfill, not guessed ingestion-date coverage.

## Parse

Proved columns: `job_no`, `open_date`, `type`, `follow_up`, `user`, `customer`, `email`, `phone1`, `phone2`, `from_city`, `from_state`, `from_zip`, `to_city`, `to_state`, `to_zip`, `miles`, `move_date`, `cf`, `lbs`, `rate`, `estimate`, `ref_no`, `source`.

Read direct cells of the results table. A cell that contains a nested table is not a header. Keep customer, email, phone, and street address inside the statement that the lifecycle already redacts from admin plan details. Tests use synthetic fixture values. Logs, collection summaries, and fixtures checked into git stay free of live customer data.

A data row has a `job_no`. The totals line has miles, cubic feet, pounds, rate, and estimate filled and no job number. Drop it. Phone 2 is not a match key.

Priority is not a column: it is the single unambiguous `prior:` value inside `follow_up`. Numeric codes 0–9 are retained. The observed label `prior: Pool` maps to 9 only alongside a verified provider Pool=9 selector. `FUSTATUS=10` means ALL, never a row priority. Missing, malformed and conflicting priority markers remain held.

`cf` is cubic feet. The normalizer reads `est_cf` or `estimated_cubic_feet`. The adapted row stores cubic feet on `est_cf`.

## Statement keys

Each kept row becomes a Granot statement, grouped by its `source` cell. Every sealed action is `lead_snapshot_apply`.

| Estimates cell | Adapted value |
| --- | --- |
| `job_no` | `job_no` |
| `phone1` | `phone` |
| `email` | `email` |
| `customer` | `customer` (the builder also sets `customer_name`) |
| `user` | `user`. Preview mapping may also set `granot_crm_username` from `user`. The statement builder deletes `granot_crm_username` and keeps `user` for Agent assertion. |
| `follow_up` `prior:` digit | `prior` and `priority` |
| `source` | `source` |
| `from_city`, `from_state` | `from` as `City, ST` when both are present, which `parseGranotCityState` splits back into `from_city` / `from_state`. A test must show the statement city equals the cell. |
| `from_zip` | `from_zip` |
| `to_city`, `to_state` | `to` as `City, ST` |
| `to_zip` | `to_zip` |
| `cf` | `est_cf` |
| `move_date` | `move_date` |
| `ref_no` | `ref_no` |
| `type` | `type` |
| `estimate` | `estimate` when the cell is present. Evidence only. The planner’s forbidden paths already include `estimate`. |

`open_date` stays off `move_date`. `phone2`, `miles`, `lbs`, and `rate` are not match keys and are not lead writes.

## Canonical Estimates preview

Production Estimates preview uses `planEstimatesIdentities` in `estimatesIdentityPlanning.ts`: build the complete statement, normalize it, resolve the exact observed source through cached Registry policy, and run the same `resolveLeadIdentity` ladder used at apply.

Matched valid snapshots become approvable lifecycle checks, including apparent no-ops and sparse rows matched by Record Link or equivalent Job Number. Every action retains its raw statement, provider `collection_captured_at`, operation identity and explicit `expected_target` where matched. Apply rechecks identity, source, temporal and assignment authority. Missing/ambiguous/deferred sources, malformed rows and unmatched/conflicting identity remain held. Missing or unresolved Granot usernames are visible warnings, not guessed assignments. Unmatched Estimates snapshots never create a Lead.

## Call Leads

A RingCentral Call Lead starts with a phone number and a source company. The job number is filled by this cycle when the lead has none.

The write-time match is the Call ladder in [identity.md](granot-lifecycle/identity.md), after a successful source-scoped policy. Source Company alone is not the key. The key is Source Granularity plus the rung below.

1. Active Record Link by normalized Job Number. A unique link returns here and skips the phone rung.
2. Prefix-equivalent `CallLead.normalized_job_no` inside that Source Granularity. A unique job returns here and skips the phone rung.
3. The same Source Granularity plus normalized phone, on current `normalized_phone_number` and `ingested_contact_snapshot.normalized_phone_number`. Call phone lookup does not read `granot_contact_snapshot`.

A lead that has a phone and no job misses rungs 1 and 2, matches on rung 3, and then the planner fills `job_no` and `normalized_job_no`. That fill is the job attach. Letter prefixes on the same digit core agree (`P5562366` and `5562366`). A nonempty stored job that is not equivalent is `job_number_conflict`. The planner returns before priority, receiver, and snapshots. The stored job stays.

A unique job already stored on a different Call Lead in that granularity sticks to that lead and does not fall through to the phone lead. Leave that ladder as it is.

Estimates preview and apply both use the canonical Source Granularity identity ladder. Phone-based attachment requires an eligible qualified non-duplicate Call Lead. Duplicate siblings do not create false competing eligible matches; genuine multiple eligible matches or a different established Job remain held.

This cycle matches leads that already exist. `lead_snapshot_apply` statements have no `route_event_class: "lead_created"`. The processor mints a lead only for that class. Estimates rows must not set `event_type` to `lead_created`, must not call `createLeadFromGranot`, and must not create a Call Lead for an unmatched phone. Unmatched rows are counted in the run and never sealed. A target that changes before apply records `unmatched`.

On a Form Lead the current phone, name and email stay: qualified contact goes to `granot_contact_snapshot` only. On a Call Lead, priority 1 or 5 also updates the current phone, name and email. `ingested_contact_snapshot` is never planned.

Form rows on the same page use the Form ladder (Record Link, `ref_no`, ObjectId-shaped ref, then source-scoped contact). The form planner still does not create Form Leads.

## What the matched lead actually receives

The planner in `leadDesiredState.ts` is the authority. This slice sends it a complete statement. It does not widen the planner.

| Field | When it is planned |
| --- | --- |
| `granot_priority` | Every temporally accepted valid priority. The digit from `prior:` is the canonical value (`canonicalizePriority`). |
| `job_no`, `normalized_job_no` | The lead has no `normalized_job_no`, and the incoming job normalizes. |
| `receiver_agent` | One active Agent for the `user` cell, a valid priority, and `receiverFillableByGranot`. With deployed `SALES_INTELLIGENCE_RECEIVER_LATEST_WINS=true` for the reviewed reassignment rule, a temporally accepted observation may replace an automatic Granot assignment; manual and source-less receivers remain protected. Checked-in default off permits only an empty receiver or replacement of a `ringcentral_rep_call` placeholder. Source written is `granot_username_match`. The same Agent is not re-stamped. |
| `quoted` true, `granot_contact_snapshot`, move fields | Priority canonical `"1"` or `"5"` only (`BROAD_ENRICHMENT_PRIORITIES`). `quoted` is never set false. |

`planQualifiedMove` writes `pickup_city`, `pickup_zip`, `pickup_state`, `delivery_city`, `delivery_state`, destination zip (`delivery_zip` on a Call Lead, `destination_zip` on a Form Lead), `cubic_feet` from `estimated_cubic_feet`, `local` / `long_distance` when both states normalize, `granot_move_size`, and `granot_service_type`. `move_date` is planned here for a Form Lead. A Call Lead gets it at any valid priority.

Priority 0 is the common new-assignment code on this page. A priority 0 follow-up updates priority, fills a missing job, and can set `receiver_agent`. It does not receive `granot_contact_snapshot`, cubic feet, or a Form Lead's move date.

An `outbound_attempt` on an unassigned subject no longer writes `receiver_agent`. An `inbound_answered` still can, with source `ringcentral_rep_call`. A later Estimates apply replaces that stored source when the Granot user resolves to a different Agent. An Owner `manual` assignment stays.

## Outreach

Priority and receiver go out in the same `synchronizeLeadFromGranot`. The lead-change tail is `GET` / cron `/api/cron/sales-outreach-lead-changes`.

- A lead that is already a desk subject is re-synced on the change, including a receiver-only change. `assigned_agent_id` follows `receiver_agent` only while that Agent has a reviewed `sales_rep` link (`subjectBuilder.ts`). Otherwise the subject stays unassigned.
- A lead that is not yet a subject is nominated for expansion admission only while `transition.expansion_admission_enabled` is on. `granot_priority` and `normalized_job_no` are in `ADMISSION_DECISION_PATHS`. `receiver_agent` is not. Putting priority in the same revision is what admits the new subject. Leave that path list as it is.
- `move_date` is also an admission path.

FINAL-01 and the configuration fixtures map codes 2 and 3 to workflow `daily`: one ordinary call each working day, the subject stays open, and a future move date does not close or hide the lead. That workflow is not Quoted. It is not in the new/quoted goal set. The three-day move from priority 0 to priority 2 stays a rep action in Granot. The persisted `cadence.priority_map` remains authoritative; deployment/backfill does not derive working-day goals or silently rewrite cadence configuration.

## Scheduled identity

The recurring cron schedules the full declared scope at 08:00, 11:00, 14:00, 17:00 and 20:00 America/New_York.
A deterministic run `_id` keyed by slot plus date window makes retries and concurrent
invocations reuse the same run, plan, and lifecycle operation IDs.
The existing Mongo `_id` index enforces uniqueness; no index migration is required.

## Reliability checks, timing and freshness (14 October 2026)

`estimatesCollection.ts` verifies enabled form controls, required direct headers and row alignment, explicit emptiness, same-session pagination and rendered transaction counts. Repeated, unsafe, out-of-window or unreconciled results fail closed. Large/incomplete multi-day renderings split adaptively; an incomplete single-day result cannot claim complete refresh. Blank individual fields differ from absent columns. `open_date` normalizes to a real date and retains original evidence; optional phone2 stays evidence, never a match key. Split city/state fields are retained even when their companion is blank.

Each row's actual provider response time is checksum-sealed as `collection_captured_at` and supplied as the Observation `captured_at`. Delayed application never becomes a fresh observation. Pre-cutover pending lifecycle receipts are claimed directly with their stored operation/time; no recapture occurs. An already-approved legacy action without both an existing receipt and verified time finishes as `technical_failure` / `RUN_REPLAN_REQUIRED`; independent stored receipts still drain.

Worker claims use one least-recent-attempt queue across fresh collection, sealed actions and eligible retries. Apply yields after 25 actions or 120 seconds, preserving recorded results; remaining fresh actions checkpoint `apply`, while pending-only runs use `waiting_match` and bounded one-minute readiness. The lifecycle receipt still owns its due clock. Terminal receipts never replay. Estimates collection/planning checks a shared 120-second budget, including login network hooks; a budget failure requests smaller windows and never claims complete coverage. Queue continuations have distinct delivery identities so repeated batches are not deduplicated away.

`granot_estimates_open_dates` stores only verified observed provider dates, with first/last observation times. Scheduled scans conservatively include every older observed month, without asserting target ownership or inventing an active-Lead rule. Complete manual backfill snapshots also extend this inventory. Unknown older scope remains an explicit coverage limitation.

Owner `GET /api/v1/admin/granot-automation/runs/freshness` returns `last_complete_coverage_at`, the latest expected New York slot, collected/completed/failed window counts, held rows and warnings. Collection completeness means every declared window collected successfully; `completed_windows` separately describes synchronization progress. Missing complete coverage for the latest scheduled slot at or before now minus 90 minutes produces `late_slot`; a newer complete scheduled slot can supersede an older miss; partial scans and held rows remain visible. Queued or collected does not mean all Lead state has converged. Release, backfill evidence and deployment flag changes were recorded in `docs/granot-estimates-reliability/RELEASE.md`, removed from the tree in `fc8166bf` (`git show fc8166bf^:docs/granot-estimates-reliability/RELEASE.md`). Josh's working-day goals remain a separate Owner configuration.
