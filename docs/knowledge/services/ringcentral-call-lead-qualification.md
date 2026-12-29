---
type: Service
title: RingCentral Call Lead Qualification
description: Qualify completed inbound RingCentral calls (120s total elapsed; answer optional) and promote them through shared ingest.
tags: [ringcentral, call-lead, qualification]
status: draft
stale_after: 2027-01-20
resource: src/services/ringcentral/
applies_to:
  - src/services/ringcentral/
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/ringcentral/
  - id: glossary
    resource: ../CONTEXT.md
    title: Platform glossary
generated:
  by: process:okf-docs-conversion
  at: 2026-09-02T18:00:00Z
---
**Platform glossary:** [`../../../../CONTEXT.md`](../../../../CONTEXT.md)  
**ADRs:** [`../../../../docs/adr/`](../../../../docs/adr/) — [0001 Mongo SoR](../../../../docs/adr/0001-mongodb-system-of-record.md)  
**Primary code:** `src/services/ringcentral/`  
**Domain terms used:** [Call Qualification](../../../../CONTEXT.md), [Call Lead Ingestion](../../../../CONTEXT.md), [Call Lead](../../../../CONTEXT.md), [Duplicate Lead](../../../../CONTEXT.md), [Caller Match Key](../../../../CONTEXT.md), [RingCentral Call Adoption](../../../../CONTEXT.md), [Source Granularity](../../../../CONTEXT.md), [Main Site](../../../../CONTEXT.md)

# RingCentral Call Lead Qualification

> **Lifecycle reference:** the complete, code-cited Call lifecycle at `9955430d` is in [`../lead-lifecycle/call-leads.md`](../lead-lifecycle/call-leads.md); start at [`../lead-lifecycle/README.md`](../lead-lifecycle/README.md). Where this page and the pack disagree, the pack was verified against code.

**RingCentral capture:** queue qualification remains mandatory for every RingCentral-created or adopted Call Lead. Historical saved evidence remains valid regardless of ingestion origin. Reporting separately preserves the exact 69-ID native Best Relocation historical inventory and accepts the owner-approved final source admission through `leads/callLeadAdmission.ts`; neither creates RingCentral qualification. Historical compatibility requires exact canonical source bindings and performs no entity writes. The bounded Owner-return final reconciliation completed November 3: 272 exception Forms and 43 exception Calls, zero new normal Leads, 495 unique memberships and all ten scoped Bookings verified. External ingestion and Granot creation remain retired; the Source Company remains active. See [final evidence](../../lead-reporting-retirement/FINAL-RECONCILIATION-2026-11-03.md). See the [billing contract and release checks](../../call-lead-billing.md).

**Role:** **Call Qualification** rules decide which Ring Central inbound calls become Call Leads, then promote them through one shared ingest path. `ingestRingCentralQualifiedCall` is the only RingCentral promotion gate: it may adopt one exact pending Granot-created Call Lead or create/shadow/dry-run a RingCentral-origin Call Lead. Routes, webhooks, cron, and scripts do neither directly.

**Hybrid strategy:** Webhooks track one telephony session and wake a Detailed Call Log check; the scheduled Call Log scan recovers late/finalized records. Both use `vetRingCentralCallLogRecord` and `qualifiedCallFromCallLog` before the same ingest gate. Per-party/session previews never authorize creation.

**System of Record:** MongoDB `call_leads`, canonical Command/Change evidence, Sheet Sync outbox, and `ringcentral_processed_calls` are authoritative for materialized outcomes. The finished caller-side account Call Log record is the duration/completion authority for both transports.

## Core **Call Qualification** rule — Owner amendment, 2026-10-20

One inbound call session qualifies when all are true:

| Criterion | Both webhook and cron |
| --- | --- |
| Direction | Parent record is `Inbound` |
| Target route | Effective-dated inbound route resolves at the parent call start. Leg fallback requires the same inbound caller and no conflicting telephony session. |
| Completion | Parent record explicitly has `finished === true`. Missing/false/invalid completion is unconfirmed and deferred. |
| Duration | Parent `durationMs >= 120000`, inclusive. Ringing, queue, conversation, hold and voicemail count. Answering is optional. |
| Caller | Normalized parent `from.phoneNumber` is present; no caller substitution from device/transfer legs. |
| Identity | Valid parent start and a Call Log id or telephony session id. |

Use precise parent milliseconds whenever supplied, even when rounded seconds disagree. Invalid supplied milliseconds fail closed. When milliseconds are absent, parent seconds are usable except exactly 120: that rounded boundary cannot prove 120 elapsed seconds and stays unqualified pending better evidence. Never sum calls by phone, sum parallel legs, borrow a leg's duration, or select the longest leg. The root remains the one caller's full elapsed interval. `qualifiedCallFromCallLog` derives end = start + elapsed and leaves `answeredAt` null; Call Log start is not an answer timestamp.

**Completion limitation:** Call Log can expose a running queue call and rewrite it later. `Accepted`, a recording, a party disconnect, or repeated unchanged reads do not prove caller completion. The optional provider `finished` marker is used conservatively: absence is unknown, never true. Such records leave no processed-call entry and are re-vetted in the existing rolling scan. Persistent missing completion evidence is omitted from billing rather than guessed. No environment flag bypasses final Call Log confirmation.

**Inbound mapping:** `ringcentral_inbound_routes` plus effective-dated `ringcentral_inbound_route_assignments`. Each cron run loads one immutable snapshot. `call-lead-sources.ts` remains migration/test seed data only.

## 1. Webhook previews (diagnostic only)

`evaluateRingCentralCallCandidate` estimates elapsed time from `callStartedAt` (fallback first observation), not answer time. An unanswered call can reach the threshold. Terminal timing must exist for a terminal preview. `Voicemail` and `Gone` are not terminal caller evidence. Session aggregation refuses mixed telephony sessions and waits for all observed parties before marking its diagnostic terminal preview; a queue/former agent ending cannot end a live transferred party. The preview's `ingestEligible` is not a creation authorization.

## 2. Webhook wake → final Call Log → shared ingest

`POST /api/webhooks/ringcentral` retains capture and per-party/session state. A mapped session touched by a disconnect, transfer, voicemail or similar ending transition wakes `qualifyWebhookCallFromCallLog`. This service queries account Detailed Call Log by exact `telephonySessionId`, ignores other sessions, and requires exactly one qualified parent record under the shared vetter. Empty, unfinished, incomplete-page or ambiguous results return `awaiting_final_call_log` without Lead/ledger mutation. The next webhook or 30-minute cron can recover it. Provider errors are logged by the existing route and the scheduled path remains the recovery lane.

The descriptor uses `ingestionSource: "webhook"` and the real Call Log id. Cron uses `call_log_sync`; both stamp `call_log_inbound_target_elapsed_at_least_120s`. Original caller and source come from the qualified parent; ingestion idempotency and business Duplicate Lead classification are unchanged. `RINGCENTRAL_WEBHOOK_CALL_LOG_VALIDATE` remains a legacy diagnostic setting and cannot disable confirmation.

## 3. Call Log cron (`call-log-sync.service.ts`)

**Route:** `GET|POST /api/cron/ringcentral-call-log-sync` (Vercel cron every 30 minutes, `CRON_SECRET`). Gated by `RINGCENTRAL_CALL_LOG_SYNC_ENABLED`. The route is a trigger and mapper only; it coordinates nothing.

Each run:

1. **Claim:** Atomically acquire the `key: "account"` state lease (`leased_until` missing or `<= now`) for five minutes. A cron request is only a trigger — **Mongo state elects the single winner.** A failed claim performs no provider request, route observation, ingest, cursor write, or Lead effect; it returns `{ ok: true, skipped: true, reason: "lease_held" }` and increments `ringcentral_call_log_lease_contention_total`. A disabled route never claims. Runs never wait or spin.
2. **Window:** `resolveWindowStart` — `windowTo` is the winner's claim instant; `windowFrom` is the earlier of the cursor overlap (`lastSyncTo - overlap`, default 15m) and the rolling lookback floor (default 12h), so the floor always wins for a recent cursor. First run uses the initial lookback (default 30m) under the same floor. The 12-hour floor is locked and does **not** shrink with the cron cadence; it guards long calls and RingCentral finalization lag.
3. **Fetch:** Detailed inbound voice Call Log, one page at a time (250/page, max 20 pages). A `429` is counted into `last_throttled_count` and rethrown — provider retry policy is unchanged. The run collects every page before ingest.
4. **Order:** Sort collected records by Call Log `startTime` oldest-first (missing `startTime` last). RingCentral pages newest-first; Duplicate Lead classification is earlier-only, so the same cron run must persist the earlier call before the later callback. A later page-fetch failure now happens before any ingest from that run.
5. **Vet:** `vetRingCentralCallLogRecord` per record — shared final elapsed/completion rule; exposes `rejectionReasons[]`.
6. **Ingest:** Qualified rows → `RingCentralQualifiedCall` with `ingestionSource: "call_log_sync"`, `qualificationReason: "call_log_inbound_target_elapsed_at_least_120s"`, `answeredAt = null`, `terminalAt = start + precise elapsed`.
7. **Renew:** The lease is renewed to `now + 5m` before the long pagination/ingest phase and while work remains. Every renewal and terminal write is fenced by `{ key, lease_owner, leased_until: { $gt: now } }`. A zero-document renewal means the lease was lost: the run stops starting new pages/records and writes no success, error, counter, or cursor as the former owner. Already committed effects stay valid and are idempotent on the next rescan.
8. **Cursor:** `lastSyncFrom`/`lastSyncTo` advance **only** in the fenced full-success update after every page and qualified record completes. Pagination failure, unrecovered throttling, vetting/route failure, adoption/conflict/ledger failure, normal-ingest failure, lease loss, or terminal-write fence loss all leave the cursor untouched, so the next run retries the same range. Re-scans are safe — ingest idempotency skips already-processed sessions/logs.

**Lease and telemetry state** (`ringcentral_call_log_sync_state(_test)`, one `key: "account"` row):

| Field | Meaning |
|-------|---------|
| `lease_owner`, `leased_until`, `lease_acquired_at` | Five-minute renewable run lease. Absent means claimable; expiry is the only recovery (a terminated process needs no cleanup). |
| `last_runtime_ms` | Whole nonnegative run milliseconds. |
| `last_adopted_count`, `last_adoption_conflict_count` | Bounded Unit 20 adoption outcomes observed by the run. |
| `last_throttled_count` | Provider throttles observed by the client; `0` when none. |
| `lastError` | A bounded code from a closed set (`route_snapshot_failed`, `provider_request_failed`, `provider_throttled`, `ingest_failed`, `state_write_failed`, `lease_lost`, `unknown_error`) — never a provider body or caller value. |

The singleton needs the unique `{ key: 1 }` index `ringcentral_call_log_sync_state_key_unique`; it is what makes a first-run race yield one winner instead of two rows. Runtime never creates it and **fails closed when it is absent**. If it is missing, recreate it with Owner approval; the original script is in git history ([retired commands](../../operations/README.md#retired-commands)). // pragma: allowlist secret

**Metrics (final-spec Section 33):** `ringcentral_call_log_runtime_ms`, `ringcentral_adoptions_total{outcome}` (`adopted|conflict|not_found|ineligible|disabled`), `ringcentral_call_log_lease_contention_total`. **Events:** `started`, `completed`, `failed`, `lease_contended`, `lease_recovered`, `lease_lost` — masked owner hash, window timestamps, duration, counts, and error code only. No caller phone/name, raw call payload, provider body, credential, token, or header ever enters state, metrics, logs, or events.

**Cadence and rollback:** `vercel.json` runs `/api/cron/ringcentral-call-log-sync` at `*/30 * * * *`. Roll back by restoring `0 */2 * * *` first, then `RINGCENTRAL_CALL_LOG_SYNC_ENABLED=false`, then (only if adoption is unsafe) `RINGCENTRAL_GRANOT_ADOPTION_ENABLED=false`. Keep the additive lease/telemetry fields and the unique safety index. Do not rewind a successful cursor without a reviewed recovery plan.

**Local script:** `node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/dev_ops/ringcentral/ringcentral-call-log-sync-run.ts` (local untracked tooling: this runner is not tracked at `9955430d`; tracked `scripts/` holds only `okf-progress.mjs`, `okf-query.mjs` and `dev_ops/seed-oi-team-fixture.ts`).

## 4. Shared ingest (`ringcentral-call-lead-ingest.service.ts`) — promotion gate

`ingestRingCentralQualifiedCall(call)` — **the only** RingCentral path that may adopt a Granot-created Call Lead, create a RingCentral-origin `call_leads` row, write a shadow row, or record a dry-run result.

### Order of operations

```
1. findProcessedCall(telephonySessionId | sessionId | callLogId)
   └─ any terminal create/adopt/shadow result → skipped_already_processed
   └─ in create mode, a saved Lead first gets any newer final Call Log result (persistRingCentralFinalCallLogResult)

2. attemptRingCentralCallLeadConvergence
   └─ only when RINGCENTRAL_GRANOT_ADOPTION_ENABLED=true
   └─ mutates only in create write mode

3. classifyRingCentralCallLeadDuplicate
   └─ for adoption, exclude the adopted Lead and same physical call
   └─ otherwise classify the normal non-adoption path

4. create only when adoption did not succeed, or shadow/dry-run per write mode

5. persist the processed-call ledger result
```

### Exact Granot-created adoption candidate

`callLeadConvergence.service.ts` owns candidate selection. A qualified call is adoptable only when it has a valid `startTime` and normalized caller phone and the query returns exactly one row satisfying every condition:

- exact active-route `source_granularity_id`;
- exact normalized caller phone against immutable `ingested_contact_snapshot.normalized_phone_number`;
- `ingestion_origin:"granot_lead_created"` and `ringcentral_convergence.state:"pending"`;
- no nonempty `ringcentral.telephony_session_id`, `session_id`, or `call_log_id`; and
- Lead `createdAt` inclusively between call start minus 12 hours and call start plus 12 hours.

The post-load phone equality check is defensive; deterministic sorting never chooses among multiple rows. Missing call start/phone and zero rows do not mutate an existing Lead. A Job-number-only / `not_applicable` Lead has no immutable phone and is never a candidate.

Exactly one candidate is adopted through the canonical `adoptRingCentralCall` command after the transaction revalidates the candidate, revision, active route assignment, source scope, phone, window, and candidate count. Adoption atomically:

- preserves `ingestion_origin:"granot_lead_created"`, the Granot contact snapshot, source scope, CPL provenance, and originating Observation reference;
- attaches complete verified RingCentral identity, route, timing, qualification, target, and source-label evidence;
- stores immutable `ringcentral.original_caller` (`phone_number`, normalized phone, capture time), separate from mutable top-level contact facts;
- sets convergence to `adopted`, performs business duplicate classification, records one revision/Entity Change and `call_lead.update` outbox intent; and
- writes the processed-call ledger in the same Mongo transaction.

Granot Call creation and RingCentral ingest share a hashed Source Granularity + normalized-phone scope fence in `ringcentral_convergence_locks`. Owner language uses [Caller Match Key](../../../../CONTEXT.md); the locked implementation key is exact Source Granularity + normalized phone — never Source Company alone. The lock contains no raw phone.

Granot Call creation is now refused before this fence (`createLeadFromGranot` throws `policy` for `CallLead`, `granotLifecycle/createLeadFromGranot.ts` L163), so the Granot side no longer runs for Calls. Historically, the Granot fence was **always on** when the Observation had a normalized phone: `ensureRingCentralConvergenceScopeLock` before the create transaction and `acquireRingCentralConvergenceScopeLock` + `findPreCreationRingCentralConvergenceCandidates` inside it. `RINGCENTRAL_GRANOT_ADOPTION_ENABLED` does **not** gate those Granot sites. Job-only Observations skip both sites (residual hole; do not invent a phone).

The ingest-side lock in `ringcentral-call-lead-ingest.service.ts` still runs **only** when `RINGCENTRAL_GRANOT_ADOPTION_ENABLED` is true. [RingCentral Call Adoption](../../../../CONTEXT.md) mutations stay flagged. Do not describe the ingest lock as always on. Concurrent one-Lead safety is required with adoption on and RingCentral write mode `create`; adoption off plus a later qualifying create can mint a twin. Mapped inbound Granot CRM Sources stay `link_only`; ordinary Granot Call `create_if_missing` is rejected. The bounded final Best Relocation command was a separate source-admission path and did not relax these capture gates; it was removed with the external ingestion in `226dba24` (2026-11-18).

More than one candidate is never guessed. `markRingCentralConvergenceConflict` atomically revalidates the full candidate set, sets every still-eligible row to `conflict` with reason `multiple_adoption_candidates` and a bounded call-identity hash, records canonical Change/outbox evidence, then allows the qualified call to continue through normal ingest. A failed conflict transaction is a technical failure, not a silent fallback. Zero/ineligible candidates also continue through normal create/shadow/dry-run behavior without mutating an existing Lead.

### Duplicate correctness

The existing business rule remains exact Source Granularity + normalized phone + a different non-duplicate Call Lead in the earlier-only 90-day window: timestamp is `>= call time - 90 days` and `< call time`. The lower 90-day boundary is inclusive; future/same-time rows are not prior Leads. Source Company alone is never the boundary. Call Log sync therefore ingests a run oldest-first so a same-batch callback can see the earlier Lead. A later call that arrives first on the webhook path, then an earlier call on a later cron run, can still miss; that residual is outside this sort.

For adoption, the guard excludes the adopted Lead ID and the current telephony session. It also excludes unresolved `granot_lead_created` rows in `pending` or `conflict` when no RingCentral session/call-log identity is attached; those rows alone cannot cause a false duplicate. An adopted Granot-created Lead from another physical call and reporting-eligible legacy/current Call Leads remain ordinary prior candidates. The duplicate guard uses `reportingEligibleCallLeadFilter`, so a fixed historical Best Relocation record or trusted final admission may be prior-call evidence without becoming RingCentral qualification. A true duplicate retains the existing `duplicate:true` and zero-CPL behavior.

### Write modes (env priority: `create` > `shadow` > `dry_run`)

| Mode | Flag | Effect |
|------|------|--------|
| `create` | `RINGCENTRAL_CREATE_CALL_LEADS=true` | `createRingCentralCallLead` → real `call_leads` + sheet sync |
| `shadow` | `RINGCENTRAL_SHADOW_CALL_LEADS=true` (create off) | `insertShadowCallLead` staging collection |
| `dry_run` | both off (default testing posture) | Ledger only, no lead row |

### Ingest actions

| `action` | Meaning |
|----------|---------|
| `lead_created` | New non-duplicate call lead |
| `lead_created_duplicate` | Call Lead created with Duplicate Lead flag, `cpl: 0` |
| `lead_adopted` | Qualified call atomically adopted into one Granot-created Call Lead |
| `lead_adopted_duplicate` | Adopted Lead also matched a different prior qualifying Call Lead |
| `shadow_recorded` | Shadow collection write |
| `dry_run` | Ledger recorded, no lead |
| `skipped_already_processed` | Idempotent skip |

### Idempotency vs business duplicate

| Concern | Mechanism | Purpose |
|---------|-----------|---------|
| **Idempotency** | `ringcentral_processed_calls` unique sparse session and call-log identity indexes + unique sparse `ringcentral.telephony_session_id` on `call_leads` | Same physical call (webhook + cron, concurrent cron, or double webhook) has one terminal winner |
| **Business Duplicate Lead** | `classifyRingCentralCallLeadDuplicate` (earlier-only 90-day window per glossary) | Different prior call, same caller + exact Source Granularity → Duplicate Lead, zero CPL |

Duplicate Call Leads still persist and **Sheet Sync** to `Duplicate Calls` tab (see [`call-lead.md`](./call-lead.md)).

**Config note:** `duplicateWindowHours` in `ringcentral-config.ts` (`RINGCENTRAL_DUPLICATE_WINDOW_HOURS`, default 24) is debug metadata only — not used by the duplicate guard (hardcoded 90 days).

### Adoption rollout, rollback, and processed-ledger index

- `RINGCENTRAL_GRANOT_ADOPTION_ENABLED=false` is the checked-in fail-closed default. False skips candidate/conflict mutation and preserves the prior qualified-call path.
- Enabling the flag attempts convergence before duplicate classification, but Lead adoption/conflict mutations still require RingCentral write mode `create`. Shadow/dry-run may evaluate the bounded outcome and then continue their normal non-mutating path.
- Roll out separately only after the unique sparse `callLogId` processed-ledger index is verified and focused/replica proofs pass. Keep the existing `RINGCENTRAL_CREATE_CALL_LEADS` / shadow posture independent.
- Roll back first by setting the adoption flag false. Never detach committed RingCentral evidence, reset convergence, rewrite Granot origin/snapshots, delete conflicts/ledger/Command/Change/outbox evidence, decrement revisions, or automatically reverse duplicate classification.

`lead_adopted` and `lead_adopted_duplicate` are terminal ledger statuses. Adoption requires both unique processed-ledger race fences: sparse unique `telephonySessionId` and sparse unique `callLogId`. Runtime index bootstrap does not create the call-log index inside an adoption transaction; adoption fails closed if either fence is missing.

`migration:ringcentral:processed-call-indexes -- --report|--apply|--verify` (retired command) owns the call-log refinement. Report is default and emits only collision counts, hashes, masked IDs, and null/empty sparse-placeholder counts. Apply refuses collisions, unsets non-identifying call-log/session placeholders, and requires the standard explicit database/apply authorization plus matching `RINGCENTRAL_COLLECTION_MODE`; verify fails when collisions/placeholders remain or the required index is absent. Unit 20 added the migration but did **not** authorize or perform a production apply. // pragma: allowlist secret

### Structured log events

Logger `msg` keys and Section 33 metrics only; nothing is persisted (the Operational Events ledger was retired in the 2026-10 server/admin slimming). Adoption outcomes also log through the Granot lifecycle catalog (`ringcentral.granot_adoption.*`).

| Event | When |
|-------|------|
| `ringcentral.call_lead.created` | Real lead, non-duplicate |
| `ringcentral.call_lead.duplicate_created` | Real lead, duplicate |
| `ringcentral.granot_adoption.adopted` | Qualified call adopted into a Granot-created Lead; the `outcome` field is `lead_adopted` or `lead_adopted_duplicate` |
| `ringcentral.granot_adoption.conflict` | Several adoption candidates; conflict recorded |
| `ringcentral.ingest.skipped_already_processed` | Idempotent skip |
| `ringcentral.call_log_sync.completed` / `.failed` | Cron run outcome |
| `ringcentral.webhook.ingest_failed` | Ingest threw on qualified session |

## Invariants

- Never create Ring Central Call Leads outside `ingestRingCentralQualifiedCall` (**Call Lead Ingestion** gate).
- Never select adoption candidates in routes, session aggregation, Call Log sync, clients, or the duplicate guard; `callLeadConvergence.service.ts` owns the exact candidate and canonical adoption/conflict operations.
- Both transports must use `vetRingCentralCallLogRecord` for final **Call Qualification**. Candidate previews cannot authorize creation.
- Both transports require a finished caller-side Call Log record and 120 seconds total elapsed. Answering is optional; calls and overlapping legs never add duration together.
- Target-number gating always uses `resolveRingCentralInboundRoute(snapshot, phone, callStartedAt)`. There is no static fallback.
- **Analytics** reconcile (`analytics-reconcile.service.ts`) is count-level comparison only — **must not** create Call Leads.
- RingCentral Mongo collections use `_test` suffix unless `RINGCENTRAL_COLLECTION_MODE=production`. // pragma: allowlist secret

## Debug / local tooling

| Tool | Purpose |
|------|---------|
| `GET /api/dev/ringcentral/*` | Candidates, sessions, decisions, processed calls, config |
| `pnpm ringcentral:webhook:monitor` | Live webhook inspection |
| `pnpm ringcentral:workflow:test` | End-to-end qualification scenarios |
| `scripts/dev_ops/ringcentral/ringcentral-call-log-sync-run.ts` (via `tsx`; untracked local tooling at `9955430d`) | Manual cron run + artifact JSON, including masked lease owner, runtime, and cursor-advanced |

## Related modules

| Module | Role |
|--------|------|
| `call-candidate-store.ts` | Per-party candidate upsert + decision persistence |
| `call-session-store.ts` | Session aggregate persistence + `processRingCentralCallSession` |
| `call-log-vetting.ts` | Call Log record qualification (cron) |
| `ringcentral-duplicate-guard.ts` | Business duplicate window |
| `callLeadConvergence.service.ts` | Exact candidate selection and canonical adoption/conflict |
| `ringcentral-config.ts` | Feature flags, write mode, sync windows |
| `processed-calls-store.ts` | Ingest idempotency ledger |
| `call-log-sync-state.store.ts` | Singleton cursor + five-minute renewable run lease with owner-fenced writes |
| `ringcentral-metrics.ts` | Section 33 RingCentral runtime/adoption/contention metrics |
| `scripts/migrations/ringcentral-processed-call-indexes.ts` (not tracked at `9955430d`; local checkouts only) | Report/apply/verify unique call-log race fence |
| `scripts/migrations/granot-lifecycle-indexes.ts` (not tracked at `9955430d`; local checkouts only) | Report/apply/verify the unique Call Log sync state singleton key index |
| `shadow-call-leads-store.ts` | Shadow-mode staging |
| `leads/callLead.service.ts` | `createRingCentralCallLead` — Mongo + Sheet Sync |
| [`call-lead.md`](./call-lead.md) | Call Lead create semantics, CPL, sheet tabs |
| [`ringcentral-integration.mdc`](../../../.cursor/rules/ringcentral-integration.mdc) | Env, webhooks, cron wiring |
| [`ringcentral-call-lead-candidates.mdc`](../../../.cursor/rules/ringcentral-call-lead-candidates.mdc) | Pipeline boundaries |

## Tests

- `call-candidate.test.ts` — evaluator, source resolution, webhook normalization
- `webhook-call-log-qualification.test.ts` — final-record confirmation, optional answering, exact-session scope, precision, ambiguity, and pending recovery
- `call-session-aggregator.test.ts` — multi-party session decisions, unanswered elapsed time and refusal to combine separate calls
- `callLeadConvergence.test.ts` / `.replica.test.ts` — exact selection, canonical adoption/conflict, atomicity, rollback, and races
- `ringcentral-call-lead-ingest.service.test.ts` — adoption-before-duplicate and continued non-adoption behavior
- `ringcentral-duplicate-guard.test.ts` — adopted-ID, unresolved-candidate, scope, and prior-window exclusions
- `processed-calls-store.test.ts` and migration tests — terminal statuses and identity fences
- `call-log-sync-state.store.test.ts` — AC-17 lease claim/expiry/renewal/takeover/fencing/release and singleton collision (Mongo assertions are replica-gated)
- `call-log-sync.service.test.ts` — AC-17 claim-before-work, loser no-op, renewal, stop-on-loss, cursor-on-full-success only, 12-hour floor, telemetry privacy, and oldest-first same-run ingest
- `call-log-sync-lease.replica.test.ts` — AC-17 real concurrent runs, cursor immobility on failure, expiry takeover, and rescan idempotency
- `ringcentral-cron.routes.test.ts` — auth, disabled skip, `lease_held` skip, safe failure, and the exact `vercel.json` entry


## Final caller result for reporting (November 3, 2026)

The final Detailed Call Log vetter carries parent `result`, observation time, Call Log identity and same-call answered evidence through the qualified ingest to `ringcentral.final_result`, `final_result_observed_at`, `final_result_call_log_id`, and `final_result_answered`. Inserts also preserve original `ringcentral.start_time`. An unrelated missed/answered leg cannot establish the parent outcome. A parent Missed result with answered evidence remains a diagnostic conflict.

Processed/replayed calls still capture newly available final evidence through `recordRingCentralFinalCallLogResult`, an idempotent audited transaction with revision/Entity Change/Sheet Sync intent. A later Detailed Call Log observation with identical final facts advances only the ordering timestamp on the qualified Call. Identity, qualification and the observation are rechecked inside the transaction. The stored timestamp fences stale and equal-time arrivals. Only a semantic correction needs a command execution, revision, EntityChange and Sheet intent. A source correction reevaluates reporting without rewriting saved qualification. Provisional webhook status cannot overwrite this fact. Reporting classification lives in `leads/callLeadReportingDisposition.ts`; only exact normalized Missed with confirmed final evidence is mapped to overnight bad-call reporting.

The one-time `ops/best-relocation-retirement/callBackfill.ts` exposes bounded, checksum-bound plan/apply/verify APIs from November 1, 2026 04:00Z through a fixed watermark. It retains timestamp discrepancies, uses source-scoped eligible Forms for audited Form Fill repair, looks up the same account/call identity for missing overnight results, and records unresolved evidence explicitly. The independent general run used `generalCallRun.ts` to bind the frozen plan to its deployment/database/watermark in a dedicated sync-state scope and required completed apply plus actual Sheet membership and independent cohort verification. That runner was removed in `226dba24`; the library remains with no runner. Production shows its 16 `recordRingCentralFinalCallLogResult` writes on 2026-11-03 and no Form Fill repairs. It can run while the entire Best Relocation source apply is held and does not imply source-ingestion completion. Production completion is recorded separately in the release record.


## November 4 ordering and Form Fill review

Final observations use the Detailed Call Log read/descriptor observation clock, not the call arrival clock. Newer identical evidence advances only the saved ordering watermark, through a plain transactional `updateOne` outside the canonical command (no command execution record, revision, EntityChange or Sheet Sync job; `ringcentralFinalResult.ts` L118–L131). Older or equal observations cannot replace it; a later changed observation commits its revision, audit and outbox together. An equal-time disagreement keeps the first saved fact. This does not reinterpret arrival, qualification or DST. See [billing policy](../../call-lead-billing.md#form-fill-convergence-and-final-evidence-ordering) and [review evidence](../../call-billing-review-2026-11-04.md).
