---
okf_version: "0.2"
type: Reference
title: Granot effects on Leads
description: Everything Granot does to a Form Lead or Call Lead at 9955430d, with each path's precedence, clock, replay key and Sheet, Outreach and Daily Operations effects.
tags: [lead-lifecycle, granot-lifecycle, form-lead, call-lead, sheet-sync]
status: current
stale_after: 2027-01-20
resource: docs/knowledge/lead-lifecycle/
verified_at: 9955430d
applies_to:
  - src/services/granotLifecycle/**
  - src/services/granotHttpCollector/scheduledLeadChange.ts
  - src/services/granotHttpCollector/estimatesIdentityPlanning.ts
  - src/services/granotHttpCollector/runWorkflow.ts
  - src/routes/granot-webhook.routes.ts
  - src/routes/granot-lifecycle-cron.routes.ts
  - src/routes/granot-automation-cron.routes.ts
  - src/routes/granot-lifecycle-admin.routes.ts
  - src/routes/extension-granot-apply.routes.ts
  - api/queues/granot-lifecycle-consumer.ts
  - api/queues/granot-automation-consumer.ts
  - ops/sales-outreach/call-lead-form-siblings.ts
owners: [team:main-server]
sources:
  - id: code
    resource: src/services/granotLifecycle/synchronizeLeadFromGranot.ts
  - id: sibling
    resource: src/services/granotLifecycle/callLeadFormSibling.ts
  - id: create
    resource: src/services/granotLifecycle/createLeadFromGranot.ts
  - id: planner
    resource: src/services/granotLifecycle/leadDesiredState.ts
  - id: scheduled
    resource: src/services/granotHttpCollector/scheduledLeadChange.ts
  - id: glossary
    resource: docs/operations/shared-glossary.md
    title: Platform glossary
---

# Granot effects on Leads

Granot is the CRM. It never qualifies a Call Lead, never sets `booked` or `cancelled`, and never mints a Call Lead. It can:

1. Write Granot fields onto a Lead it matched (`synchronizeLeadFromGranot`).
2. Not any more: mint a **Form Lead** from a `lead_created` event (`createLeadFromGranot`). Since December 30, 2026 that webhook is [only stored](../granot-lifecycle/capture.md#webhooks-that-are-only-stored).
3. Establish, attach, confirm or dispute a **Granot Record Link** (job ↔ Lead ↔ Booking).
4. Mirror a Form Lead's job, priority and receiver onto the same customer's qualified Call Lead (`mirrorFormLeadToCallSibling`).
5. Open a booking case, only when an Owner resolves a Granot discrepancy in Admin. A Booked row from the browser extension only updates its Lead. See [bookings-and-cancellations.md](bookings-and-cancellations.md).

All line ranges are at `9955430d`. Words follow the [glossary](../../operations/shared-glossary.md). Tab routing is owned by [reporting-and-sheets.md](reporting-and-sheets.md); Desk effects by [downstream-consumers.md](downstream-consumers.md).

## 1. Entry points

| Entry point | Kind | Path into the Lead | Lead types |
|---|---|---|---|
| `POST /api/webhooks/granot/priority-updated` (`routes/granot-webhook.routes.ts`) | route | [Off since December 21, 2026](../../operations/granot-ingress-code-map.md#granots-webhooks-are-off). Captures a receipt and publishes a queue wake-up. No Lead write in the request. `lead-created` and `booking-status-changed` are [only stored](../granot-lifecycle/capture.md#webhooks-that-are-only-stored) and never reach a Lead. | both |
| `api/queues/granot-lifecycle-consumer.ts` (`drainRequestedReceipt`) and cron `/api/cron/granot-lifecycle-drain` every 5 min (`routes/granot-lifecycle-cron.routes.ts` L28–L31) | queue, cron | `drainer.ts` → `granotObservationProcessor` → `processGranotObservation` | both |
| `PATCH /api/v1/form-leads/:id/granot-sync`, `POST /api/v1/call-leads/enrichment/sync`, `POST /api/v1/call-leads/booked-reconciliation/sync` (`routes/extension-granot-apply.routes.ts` L38–L119) | extension | `extensionApply.ts:applyExtensionGranotItem` captures a `browser_extension` receipt and runs the same processor synchronously (`claimAndProcessOrPoll`). Owner extension session required (L123+). | Form (PATCH), Call (both POSTs) |
| Cron `/api/cron/granot-estimates-in-process` hourly `0 * * * *` (`routes/granot-automation-cron.routes.ts` L47–L80, `vercel.json`) and `api/queues/granot-automation-consumer.ts` (`runGranotWorker`) | cron, queue | Preview: `estimatesIdentityPlanning.ts:planEstimatesIdentities`. Apply: `runWorkflow.ts` L540–L545 → `scheduledLeadChange.ts:applyScheduledLeadChange` (schema 3 runs) or `automationApply.ts:resumeCapturedAutomationAction` (a saved capture or a run below schema 3). | both |
| Owner routes `/api/v1/admin/granot-lifecycle/*` (`routes/granot-lifecycle-admin.routes.ts` L185–L502) | route | Discrepancy, booking-case and requeue commands (§7, and [bookings-and-cancellations.md](bookings-and-cancellations.md)). | both |
| `pnpm granot:call-lead-form-siblings --target=<db> [--apply]` (`ops/sales-outreach/call-lead-form-siblings.ts`) | script | Owner-approved backfill: runs `mirrorFormLeadToCallSibling` per Form Lead with origin `owner_backfill` (L111). Supported. | Call |

Webhook versus scheduled versus extension, in one line each:

- **The priority webhook and the extension** share one path: receipt → Observation → `processGranotObservation` → `synchronizeLeadFromGranot`, then the bounded post-commit steps (lead-link wake and sibling mirror).
- **Scheduled Estimates (schema 3, since `5137f06f`, November 19)** skip the receipt. `applyScheduledLeadChange` re-plans inside one transaction and commits a real change, or, for an already-current Lead, an owed Record Link or Form sibling catch-up (§6, since Track A `15987e9c`).

## 2. What Granot may write on a matched Lead

**Source:** `granotLifecycle/authorizedDesiredState.ts` `GRANOT_LEAD_WRITE_PATHS` L7–L34, `FORBIDDEN_DESIRED_STATE_METADATA_PATHS` L74–L96, `assertAuthorizedLeadDesiredState` L150–L198; planner `leadDesiredState.ts:planMatchedLead` L316–L410.

Allowlist: `job_no`, `normalized_job_no`, `granot_priority`, `quoted` (never `false`), `receiver_agent`, `receiver_agent_source`, `receiver_agent_source_value`, `granot_contact_snapshot`, the six contact leaves, the move fields (`pickup_*`, `delivery_*`, `destination_zip` Form-only, `delivery_zip` Call-only, `move_date`, `cubic_feet`, `local`, `granot_move_size`, `granot_service_type`).

Forbidden in any Granot desired state: `booked`, `cancelled`, `cpl`, `lead_source_company`, `source_granularity_id`, `ingestion_origin`, `move_size`, the ingested snapshots, `estimate`, `payment`, `balance`, and all provenance metadata. **Granot sync can never book, cancel, re-price or re-source a Lead.** Granot also never writes `duplicate`, `form_fill`, `bad_lead`, `created_on_unmatched`, `no_sync` or `ringcentral.*`.

The planner only ever fills these paths:

| Field | Rule (`planMatchedLead`) | Lines | Form | Call |
|---|---|---|---|---|
| `granot_priority` | Set from a valid canonical priority unless the Observation has an `invalid_priority` issue. | L336–L342 | yes | yes |
| `job_no`, `normalized_job_no` (**Job Number link**) | Only into an **empty** `normalized_job_no`. A different existing job makes the whole plan `conflict / job_number_conflict` (L327–L334, `conflictingJob` L623–L630). Never on a `priority_only` target. | L344–L350 | yes | yes |
| `receiver_agent`, `receiver_agent_source = "granot_username_match"`, `receiver_agent_source_value` (+ `receiver_agent_name_snapshot`, `receiver_agent_set_at` stamped in the command L671–L674, L725–L730) | Needs a resolved active Agent, a valid priority and `receiverFillableByGranot` (L126–L135). Latest-wins off (default; env `SALES_INTELLIGENCE_RECEIVER_LATEST_WINS`): only an empty receiver, or a different Agent over a `ringcentral_rep_call` placeholder. On: `receiverReplaceableByGranot` L149–L160 (never `manual` or source-less). Rechecked in the transaction (`synchronizeLeadFromGranot.ts` L334–L346) and the Agent must still be active (L732–L746). | L352–L364 | yes | yes |
| `quoted = true`, `granot_contact_snapshot`, move fields, `local` | **Broad enrichment only on priority 1 or 5** (`BROAD_ENRICHMENT_PRIORITIES` L95). Contact (`planQualifiedContact`): on a **Form Lead** it goes into the snapshot only, so Granot never overwrites the current name, phone or email. On a **Call Lead** (since December 18, 2026) it also updates the current name, phone and email; a field Granot omits keeps its last accepted value. `local` = same origin and destination state → `local`, else `long_distance` (L446–L448). | L366–L378, L423–L451 | yes | yes |
| `move_date` | Form: inside broad enrichment (L440–L442). Call: any valid priority with a move date, not `priority_only` (L380–L384). The command skips an equal date read in its own transaction (`synchronizeLeadFromGranot.ts` L587). | as listed | 1/5 only | any valid |

Eligibility of the matched Lead (identity ladder, `identity.ts`):

- **Duplicate Form Lead:** ineligible. Identity returns `duplicate_form_lead_ineligible` (L694–L699), the plan becomes `unmatched` (`leadDesiredState.ts` L580–L585), and the command refuses it (`synchronizeLeadFromGranot.ts` L161–L163).
- **Bad Form Lead:** `priority_only` (`identity.ts` L705–L713). Only `granot_priority` may change (`synchronizeLeadFromGranot.ts` L324–L330).
- **Call Lead ladder** (`resolveCallLadder` L784–L835): active Record Link → same Source Granularity + equivalent job (`call_job_no_exact`) → same Source Granularity + phone (`source_scoped_contact`). Only the phone rung drops `duplicate` Calls (L893–L895); the command repeats that check (L164–L169). **The direct ladder does not test reporting eligibility, `form_fill`, `bad_lead` or `created_on_unmatched`.** A Form Fill Call is matched and updated like any other Call. A Granot job never qualifies a Call (Owner directive 2026-11-03); no Granot path writes qualification.

## 3. `synchronizeLeadFromGranot`

**Source:** `granotLifecycle/synchronizeLeadFromGranot.ts:synchronizeLeadFromGranot` L78–L101, `applySynchronizeLeadOperation` L145–L318 @ `9955430d` (L147–L320 @ `25aecf5e`; Track A added `dispute_recorded` to the conflict result and exported the exact-job link lookup as `findExactActiveRecordLink`, L840).

| Aspect | Rule |
|---|---|
| Trigger | Processor `maybeSynchronizeMatchedLead` (`processor.ts` L969–L1173) for webhook and extension receipts; `applyScheduledLeadChange` (`scheduledLeadChange.ts` L162–L278 @ `25aecf5e`) for scheduled runs. |
| Preconditions | Live mode, `lead_writes_enabled`, all eight effect gates (L81–L87). `domain_revision` equals the planned revision (L158–L160). The Observation is newer than `last_accepted_granot_observation` (L171–L177). |
| Precedence | Temporal winner first: an older or same Observation never wins (`granotTemporal.ts`). Then Record Link conflict beats any Lead change (L181–L184). A job already on the Lead beats a new job (plan conflict). Owner booking commands own `booked`. |
| Time window / clock | No window. Order by the Observation's `captured_at` (UTC instant). Pending matches retry on `nextPendingMatchDueAt` until `match_window_expired` (`leadDesiredState.ts` L293–L313). |
| Idempotency | Webhook/extension: key `granot:synchronize-lead:<observation_id>` (`authorizedDesiredState.ts` L256–L258) plus `expected_domain_revision` CAS (L676–L690). Scheduled: key `scheduled-estimate:<source id>`, deterministic Observation/Decision IDs hashed from the operation ID (`scheduledLeadChange.ts` L96–L130 @ `25aecf5e`). |
| Fields written | `reportable` paths from §2, plus `last_accepted_granot_observation` always, `current_contact_provenance` / `granot_contact_revision` / `last_granot_contact_change` when contact leaves change, `current_move_provenance` when a move path changes (`buildLeadUpdate` L572–L645). With no Lead change and only a new link, only the temporal winner advances (L695–L723). |
| EntityChange | `synchronizeLeadFromGranot` on the Lead (`FORM_LEAD_CHANGE_PATHS` / `CALL_LEAD_CHANGE_PATHS`) and on the `GranotRecordLink` when established/attached (L277–L289). The revision stamp advances `domain_revision` (`domainCommands/entityChange.ts` L435–L466). A change to `phone_number`, `duplicate` and similar schedules Form Fill work (L418–L421); Granot sync does not write those paths in practice. |
| Sheet Sync | `source_lead` / `form_lead.update` or `call_lead.update`, enqueued in the transaction **only when a non-`granot_priority` reportable path changed** (L187–L191, L299–L307). Priority-only changes plan no Sheet work. The shared planner then upserts the Lead's current tab in place (a Form Fill Call stays on Duplicate Calls). |
| Outreach | The Lead EntityChange row feeds the Lead-change tail. `granot_priority`, `normalized_job_no`, `move_date` and `last_accepted_granot_observation` are admission decision paths (`salesOutreach/subjects/feed.ts` L147–L161). Scheduled runs also refresh Pool and the open subject in the same transaction when priority changed (`scheduledLeadChange.ts` L270–L272 @ `25aecf5e`). |
| Daily Operations | `granot.linked` after commit for `applied` or `linked` only, dedupe `decision:<id>:granot.linked` (`finalizeSynchronizedLead` L119–L122 @ `9955430d`, L121–L124 @ `25aecf5e`; `dailyOperations/recordGranotFacts.ts` L140–L168). Skipped on an idempotent replay. |
| Outcomes | `applied`, `linked` (link only), `already_current` (equal-date-only work with an exact link, L195–L197), `conflict`. Anything else is a race and is re-planned up to 3 times (`processor.ts` L997, L1172). |

### Call move-date recovery (`recoverCallLeadMoveDate`)

**Source:** `granotLifecycle/callLeadMoveDateRepair.ts:callMoveDateRecovery` L22–L31, `recoverCallMoveDate` L55–L94; operator script `ops/sales-outreach/call-lead-move-dates.ts` (dry run by default, `--apply` behind the production-writer guard).

- Only a jobbed Call Lead with no `move_date`. The date comes from the newest valid accepted Observation of that Lead whose job is equivalent.
- Writes `move_date` only, CAS on `domain_revision` and `move_date: null` (L75–L76). EntityChange `recoverCallLeadMoveDate` (L78–L80); `move_date` is an Outreach admission path, and the command refreshes the open Desk subject. No Sheet job, no Daily Operations fact.
- Key `call-move-date:<lead>:<observation>`, run ID `call-move-dates-2026-10-15`. Production: 149 rows on 2026-10-15. Historical one-time repair; the script remains in the tree.

### Two ways a Call Lead gets a job

> Re-verified against the Track A merge (PR #243, `15987e9c`; `main` = `25aecf5e`) on November 20. Rules changed by Track A cite `25aecf5e`.

1. **Granot matched the Call directly.** The Granot source label resolves to a **call** Source Granularity, so the Call ladder runs and `synchronizeLeadFromGranot` writes `job_no`, priority, receiver and move facts onto the Call. `granot_form_sibling` stays empty. This is the Owner's reference Call `6ae907f26f28ecf54e7aff42` (TBM Prime Inbounds): `createCallLead` 2026-11-02 22:00:17 UTC; `synchronizeLeadFromGranot` 22:00:47 via `granot_webhook` (job, priority, receiver, contact snapshot, move fields, `quoted`); again 23:28:20 via `granot_http_automation` (snapshot and move provenance); again 2026-11-03 00:36:23 via `granot_webhook` (priority to 5); `confirmGranotBooking` 14:23:29 (`booked`); `recordRingCentralFinalCallLogResult` 22:26:10. No Form Lead holds its job. It stays on Duplicate Calls (row 310) because `form_fill: true`. Production read 2026-11-20 12:48 New York.
2. **The Form→Call sibling mirror.** Granot files the job under the Form source. The Form ladder resolves the Form Lead, and after the Form result the mirror (§5) copies the job onto the qualified Call Lead and stamps `granot_form_sibling`.

## 4. `createLeadFromGranot` (Form Leads only)

**Source:** `granotLifecycle/createLeadFromGranot.ts:createLeadFromGranot` L158–L212, `executeCreation` L214–L558, `createGranotFormLead` L581–L740, `reserveRecordLink` L741–L819. Planner: `leadDesiredState.ts:planNoMatch` L254–L314, `evaluateMinimumCreationData` L216–L252.

| Aspect | Rule |
|---|---|
| Call guard | `if (input.lead_model === "CallLead") throw new CreateLeadFromGranotRaceError("policy")` (L163). The snapshot rule allows creation only for `selected_lead_model === "FormLead"` and `route_event_class === "lead_created"` (L109–L115); `executeCreation` rejects any other model (L324–L330); the planner mints only Forms (`leadDesiredState.ts` L263–L284, L226–L229). |
| Preconditions | `lead_creation_enabled` and all gates including `lead_created_policy = create_if_missing` (L300–L316). A normalized job, a deterministic route, name + phone, both states and ZIPs and a move type (L216–L252). Identity finds no Lead and no candidate (L341–L350). Active company and an active **form** granularity (L352–L369). Payload checksum must match (L376–L389). |
| Fields written | A new Form Lead: `ingestion_origin: "granot_lead_created"` (L643), `job_no`, `normalized_job_no`, `granot_priority` (valid only), `quoted` (true on priority 1 or 5, L720–L723), contact and move from the Observation, both ingested and Granot snapshots, `last_accepted_granot_observation`, receiver from a resolved Agent with `receiver_agent_source: "granot_username_match"`, source assignment, `local`, and the CPL snapshot at the Observation's `captured_at` (L390–L393). `duplicate` keeps the model default `false`: this path runs no Form duplicate check (see [form-leads.md](form-leads.md)). |
| Record Link | Created or attached to the new Lead in the same transaction (`reserveRecordLink` L741–L819). |
| Idempotency | Key `granot:create-lead:<observation_id>` (L99–L101) and the payload checksum. |
| EntityChange | `createLeadFromGranot` on the Form Lead (revision 0) and the Record Link (L452–L475). Form-phone paths schedule Form Fill work, which can flip matching qualified Calls (see [duplicates-and-form-fill.md](duplicates-and-form-fill.md)). |
| Sheet Sync | `source_lead` / `form_lead.create` (L506–L514). |
| Outreach | Revision-0 `createLeadFromGranot` counts as intake creation (`subjects/feed.ts` L228–L230). |
| Daily Operations | `granot.minted` and the ordinary Form Lead fact after commit (L193–L205); missing-rate CPL alert when unresolved (L179–L181). |
| Time window | None. Clock: Observation `captured_at` for CPL and `timestamp`. |

Production (read 2026-11-20 17:37 UTC): 2,078 Form Lead creations, latest 2026-11-20 04:49 UTC. **8 historical `createLeadFromGranot` Call rows**, 2026-09-02 19:24 to 2026-09-03 14:48 UTC, from before Granot Call creation was retired. They are historical-only. Their Calls stay subject to the RingCentral-only reporting gate.

## 5. The Form→Call sibling mirror (`mirrorFormLeadToCallSibling`)

**Source:** `granotLifecycle/callLeadFormSibling.ts`: `eligibleSibling` L121, `planFormSiblingUpdate` L127–L173, `loadFormSiblingCandidates` L176–L193, `findFormsNeedingSiblingUpdate` L207–L243, `hasSyncedCallsRow` L245–L249, `mirrorFormLeadToCallSibling` L282–L324, all @ `25aecf5e` (L1–L193 are unchanged in behavior from `9955430d`; only the L28 import added `jobNumberDigitCore`). Owner directive 2026-10-28/29 (workspace `AGENTS.md`).

### Eligibility gate

The Form must be non-duplicate, not bad, and hold `job_no` and `normalized_job_no` (L134). The Call must pass `eligibleSibling`:

- `hasReportingEligibleCall` (`leads/callLeadAdmission.ts` L52–L61): a saved RingCentral inbound queue qualification, **or** one of the 69 preserved Best Relocation historical IDs carrying the Best Relocation slug, company ID and Call feed ID (`hasLegacyBestRelocationCall` L43–L49), **or** a trusted final-import `external_call_admission` on a Lead with `source_company: "best_relocation_leads"` whose company and feed match the fact (L57–L60);
- **and** `duplicate !== true` (not a 90-day repeat);
- **and** `created_on_unmatched !== true`.

The loader also pre-filters with `reportingEligibleCallLeadFilter()` (L182, L188). `form_fill`, `bad_lead` and `no_sync` on the Call are **not** part of the gate. A Form Fill Call is the normal mirror target and is updated in place on Duplicate Calls.

### Target selection (precedence)

1. **Job rung:** eligible Calls holding an equivalent job. One wins with basis `job_no`; more than one → `multiple_call_siblings` (L135–L141).
2. **Phone rung** (only when no job candidate): eligible, jobless Calls in the same `lead_source_company` whose current or ingested phone matches any Form phone (current, ingested or Granot), created within **45 days** of the Form (`FORM_SIBLING_WINDOW_DAYS` L39, UTC instants, L143–L149). One wins with basis `phone_source_company`.
3. A Call already linked to a different Form → `sibling_of_other_form` (L151–L152).

### What it writes on the Call Lead

| Field | Rule |
|---|---|
| `job_no`, `normalized_job_no` | Only when the Call has no job (L155–L158). A different job is never overwritten. |
| `granot_priority` | When the Form's differs (L159). |
| `receiver_agent`, `receiver_agent_name_snapshot`, `receiver_agent_source` (the Form's, default `granot_username_match`), `receiver_agent_source_value`, `receiver_agent_set_at` | Only when the Form has a receiver with a non-empty name snapshot and its Agent differs from the Call's, and only over an empty receiver or an automatic one (`ringcentral_answered`, `ringcentral_rep_call`, `granot_username_match`); never over `manual` or a source-less receiver (L42, L160–L167). |
| `granot_form_sibling` `{form_lead_id, normalized_job_no, basis, linked_at}` | When missing or for another job (L168–L170). |

It never creates a Lead and never writes the Form Lead, a Record Link, a Decision, `booked` or the Call's `last_accepted_granot_observation`.

| Aspect | Rule |
|---|---|
| Idempotency | Key `granot-form-sibling:<form>:<call>:r<call revision>:<first 32 hex of the sha256 of the mirrored values>`; the hash leaves out `receiver_agent_set_at` and `granot_form_sibling` (L288–L293 @ `25aecf5e`). It re-plans inside the transaction and CASes on the Call's `domain_revision` (L297–L308). |
| EntityChange | `mirrorFormLeadToCallSibling` on the Call Lead (L310–L312 @ `25aecf5e`). |
| Sheet Sync | `source_lead` / `call_lead.update` only when the Call already has a synced row on Calls, Duplicate Calls or Bad Call Leads, its disposition is not `excluded`, effective No-Sync does not apply, **and** `job_no` or the receiver name changed (L245–L249, L314–L317 @ `25aecf5e`). Priority-only mirrors plan no Sheet work. The planner keeps a Form Fill Call on Duplicate Calls. A never-delivered Call is not newly admitted. |
| Outreach | The tail recognizes this command touching `granot_form_sibling` and nominates a related-Form job `sod:lead-change:FormLead:<form>:related:CallLead:<call>:change:<change>` (`subjects/feed.ts` L95–L108). The Desk then excludes the Call as `form_lead_holds_job`. |
| Daily Operations | None. |
| Time window | 45 days between Form and Call creation, phone rung only. No window on the job rung. |

### When it runs

> Re-verified against the Track A merge (PR #243, `15987e9c`; `main` = `25aecf5e`) on November 20. Rules changed by Track A cite `25aecf5e`.

| Path | When | Bound |
|---|---|---|
| Processor (webhook, extension, pre-schema-3 automation receipts) | After any Form Lead result `applied`, `linked`, `created` or `already_current`, live writes only, not shadow mode, and only when the receipt loads and an initiator resolves; otherwise the mirror is skipped with no log (`processor.ts` L240–L258, L245–L253, `FORM_SIBLING_OUTCOMES` L274) | 2 s, never throws (`boundedLeadLinkWake` L277–L288, `LEAD_LINK_WAKE_TIMEOUT_MS` L271) |
| Scheduled direct apply (schema 3) | After any committed Form outcome except `conflict`: an `applied` change, a `linked` Record Link, or an `already_current` sibling catch-up promoted by planning (§6; `scheduledLeadChange.ts` L292–L303 @ `25aecf5e`) | 2 s, never throws (`boundedLeadLinkWake`); result on the receipt's `post_commit.form_sibling` |
| Owner backfill script | On demand | n/a |

Production (read 2026-11-20 12:47 New York): 52 `mirrorFormLeadToCallSibling` Call rows, 2026-10-29 02:13 to 2026-11-17 16:25 UTC. 39 are the October 29 Owner backfill (38 on Form Fill Calls); 8 came from `granot_http_automation` receipts and 5 from `granot_webhook` (priority only). 47 Call Leads carry `granot_form_sibling`.

## 6. Scheduled Estimates runs: follow-ups for already-current Leads

> Re-verified against the Track A merge (PR #243, `15987e9c`; `main` = `25aecf5e`) on November 20. Rules changed by Track A cite `25aecf5e`.

The November 20 review found three gaps in the scheduled path introduced by `5137f06f` (November 19): no Record Link for an already-current Lead, no sibling catch-up from an already-current Form, and unbounded post-commit steps ([review](https://github.com/jbell-rusty-vantage/vantage-movers-server/blob/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs/operations/SERVICE-REVIEW-2026-11-20.md#granot-runs-and-lead-updates)). Track A (PR #243) closed all three. At `25aecf5e`:

**Planning promotes owed follow-ups.** `granotHttpCollector/estimatesIdentityPlanning.ts:promoteFollowUps` L288–L345 @ `25aecf5e` takes the rows planned as `unchanged` with outcome `already_current` (classification L235) and promotes a row to `update` with a `follow_up` list when it owes work the webhook processor would do:

| Follow-up | Owed when | Source |
|---|---|---|
| `record_link` | The ladder did not reach the Lead through a Record Link, and no active link holds the row's exact job (or that link has no Lead). A link naming another Lead is never contested from an already-current row. **A Call Lead qualifies only while reporting-eligible**: `hasReportingEligibleCall` (via `reportingEligibleCallLeadFilter`) and not `created_on_unmatched` (Owner, November 20). | `EstimatesFollowUp` L32, `findEligibleCallLeads` L57–L63, `linkOwed` L320–L321 |
| `form_sibling` | The Form Lead's qualified Call sibling is behind: `findFormsNeedingSiblingUpdate` plans each candidate Form with the unchanged `planFormSiblingUpdate` (so the sibling gate is the same) and confirms with the update's own loader. Letter-prefixed job variants are not found in this batch read; the Form's next applied change or webhook still reaches them. | `callLeadFormSibling.ts:findFormsNeedingSiblingUpdate` L207–L243 @ `25aecf5e` |

Bounds (constants at L35–L39):
- **Cap:** at most `FOLLOW_UP_PROMOTION_CAP` = 50 promoted rows per plan; the rest count as `follow_up_deferred` and drain in later slots. Promoted rows are placed after the plan's real updates (L340–L342).
- **Form backoff:** a Form whose scheduled sibling catch-up committed within `FORM_SIBLING_RETRY_AFTER_MS` = 6 hours loses its `form_sibling` follow-up (`follow_up_form_sibling_backoff`, L322–L327). If the same Form also owes a `record_link`, it is still promoted for that, and its `linked` commit then runs the sibling update after commit anyway (`scheduledLeadChange.ts` L292). Only scheduled `already_current` Decisions count, not webhook ones (`findRecentScheduledSiblingCatchUps` L65–L79).
- **Read bound:** each batched read has `maxTimeMS` 5,000 (`FOLLOW_UP_READ_MAX_TIME_MS`). A failed read promotes nothing for that plan (`follow_up_unavailable`) and every other unchanged row still writes no per-Lead history.

**Apply rechecks inside the transaction.** `granotHttpCollector/scheduledLeadChange.ts:applyScheduledLeadChange` L80–L314 @ `25aecf5e`:
- A real change commits `applied` as before.
- An `already_current` row whose gates all pass (L194–L196) commits `linked` when a link is owed: the Observation carries a job, the ladder did not use a Record Link, the exact job has no active link (`findExactActiveRecordLink`) or its active link has no `lead_ref` (the attach case), and the Lead is a Form or an admitted Call (`admittedCallLead` L317–L320: `hasReportingEligibleCall` and not `created_on_unmatched`) (L197–L204).
- Otherwise, for a Form whose sibling update would write (`loadFormSiblingCandidates` + `planFormSiblingUpdate`), it commits only the Observation and an `already_current` Decision that the sibling update cites; the Form Lead itself is unchanged (L205–L215).
- A Record Link conflict found while applying a change now commits `conflict` once, keeping the dispute the Lead command recorded (`dispute_recorded`); an already-disputed link leaves no new history (L252–L257).
- Anything else rolls back with no per-Lead history (`SkippedChange`). Committed outcomes: `applied`, `linked`, `already_current`, `conflict` (L57–L58). An idempotent replay reads the committed Decision to know what it did (`committedOutcome` L322–L325).

**Post-commit steps are bounded and never throw (L282–L313).** After `applied` or `linked`, the Lead-link wake runs through `boundedLeadLinkWake` with the webhook path's 2 s bound (`processor.ts` L271, L277). For a Form Lead with any committed outcome except `conflict`, `mirrorFormLeadToCallSibling` runs under the same bound. Each result is recorded on the action receipt as `post_commit` (`lead_link_wake`: `done`/`timeout`/`failed`; `form_sibling`: `updated`, a skip reason, or `timeout`/`failed`) (`automationApply.ts:ScheduledPostCommitOutcome` L47–L58 @ `25aecf5e`). A failure no longer escapes into `EstimatesApplyRetry`.

Scheduled apply still never creates a Lead and never uses Call `create_if_missing`. The sibling update never creates or qualifies a Call; its gate is unchanged (§5).

**Archive and Pool readers.** The scheduled-run archive accepts `linked` actions (`granotHistory/scheduledRunArchive.ts` L67–L68), and Pool admission treats a scheduled Observation with a `linked` Decision as completed (`salesOutreach/pool/admission.ts` L168–L169), both @ `25aecf5e`.

Tests (unit, offline): `granotHttpCollector/estimatesIdentityPlanning.test.ts`. Replica: `granotHttpCollector/scheduledFollowUp.replica.test.ts` (results in [COVERAGE.md](https://github.com/jbell-rusty-vantage/vantage-movers-server/blob/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs/knowledge/lead-lifecycle/COVERAGE.md#tests)).

## 7. Granot Record Links

A Record Link (`models/GranotRecordLink.ts`) binds one active `normalized_job_no` (unique among `state: "active"`, L48–L51) to at most one Lead (`lead_ref`) and one Booking (`booking_ref`). It writes no Lead field.

| Action | Where | Effect |
|---|---|---|
| Establish | Sync with no active link (`synchronizeLeadFromGranot.ts` L370–L372, L498–L548 @ `25aecf5e`); scheduled `linked` follow-up for an already-current Form or admitted Call (§6); processor decision-only path for a job proposal (`processor.ts` L423–L470); `reserveRecordLink` on Form creation; `confirmGranotBooking` when no link exists | New active link, revision 0, EntityChange on the link. |
| Attach | Active link without `lead_ref` (L384–L386, L550–L574 @ `25aecf5e`) | `$set lead_ref` (+ `source_scope`). |
| Confirm | Link already on this Lead (L387, L652–L667 @ `25aecf5e`) | Observation pointers only; no EntityChange. |
| Conflict | Link on another Lead (`record_link_conflict`), another job, or another source scope (L373–L383 @ `25aecf5e`) | `disputed: true`, `dispute_reason`, EntityChange on the link; Decision `conflict`; **no Lead write** (L408–L484 @ `25aecf5e`). On the scheduled path the dispute is now committed once (§6). |
| Booking claim | `confirmGranotBooking`, `createReferralBooking` | `$set booking_ref`, clears `disputed` (see [bookings-and-cancellations.md](bookings-and-cancellations.md)). |
| Release | `deleteBookedLead` → `releaseLiveBookingClaims` | `$unset booking_ref`. |

### Discrepancy Owner commands (not Lead-mutating)

Routes `POST /api/v1/admin/granot-lifecycle/discrepancies/:id/{re-evaluate,correct-record-link,no-action}` (`granot-lifecycle-admin.routes.ts` L185–L207), Owner registry actor, one `Idempotency-Key` header, `executeIdempotentCanonicalCommand`, discrepancy CAS on `{state: "open", revision}`.

| Command | Source | Effect |
|---|---|---|
| `reEvaluateGranotDiscrepancy` | `discrepancyOwnerCommands.ts` L54–L104 | Reclassifies the newest evidence; may open or refresh a booking or release case. No Lead, no EntityChange. |
| `correctGranotRecordLink` | L106–L148 | Old link → `superseded` with `superseded_by`; new active link to the selected Lead, copying `booking_ref`. The selected Lead must already hold the job (L189–L193). **No Lead field changes**: no job moves, no `booked` change, and `BookedLead.lead_ref` is not updated. EntityChange on both links. |
| `resolveGranotDiscrepancyNoAction` | L41–L52 | Resolution `no_action`. |

Production: 4 `correctGranotRecordLink`, 3 `reEvaluateGranotDiscrepancy` and 8 `resolveGranotDiscrepancyNoAction` executions, all 2026-08-20. `granot_lifecycle.receipt.requeue` (`operations.ts:requeueDeadLetterReceipt` L229–L312) changes only a dead-letter receipt back to `pending`; it is not Lead-mutating.

## 8. Priority 5 means "booked in Granot", not booked

- **Lead:** `granot_priority: "5"` is stored like any priority, and it triggers broad enrichment (`quoted: true`, contact snapshot, move fields) exactly like priority 1 (`leadDesiredState.ts` L95, L366–L378). It never writes `booked` (forbidden path).
- **Desk:** the active configuration maps code `5` to workflow `closed`, closure reason `granot_booked` (configuration data; [downstream-consumers.md](downstream-consumers.md)).
- **Booking cases:** a case opens only on actual `booked` or `release` evidence (`bookingReconciliation.ts:classifyBookingReconciliation` L1106–L1210). Priority 5 is pairing evidence on the case (`bookingPriorityPairing.ts` L82–L132: `priority_5_then_booked`, `booked_carries_priority_5`, `booked_without_priority_5`) and the fallback latest action when a case has no booking evidence (`bookingIntakeLatestAction.ts` L16–L26).
- **Sheets:** priority is not a column or routing input; a priority-only change plans no Sheet job.

## 9. Worked example: a Form Fill Call on Duplicate Calls receives its Form's job through the mirror

Production read 2026-11-20 12:48 New York. Customer A, phone `+1555555xxxx`, source company `tbm_leads`.

| Time (UTC, 2026-11-17) | Event | Evidence |
|---|---|---|
| 15:33:44 | `createFormLead`, `ingestion_origin: wordpress_form`, `duplicate: false` | Forms row 8278 |
| 15:57:18 | `synchronizeLeadFromGranot` on the Form via `granot_webhook`: `job_no`, `normalized_job_no` (job 55677xx), `granot_priority`, receiver | Form revision 1 |
| 16:00:17 | `createCallLead` from the RingCentral queue: qualification `call_log_inbound_target_elapsed_at_least_120s`, `form_fill: true` (same phone, same company, non-duplicate Form), `duplicate: false`, `created_on_unmatched: false`, `no_sync: false` | Duplicate Calls row 360 |
| 16:25:43 | `mirrorFormLeadToCallSibling` via `granot_http_automation`, basis `phone_source_company`: `job_no`, `normalized_job_no`, `granot_priority` (7), receiver fields (`granot_username_match`), `granot_form_sibling` | Call revision 2 |

The Call kept `form_fill: true` and stayed on Duplicate Calls (row 360, `synced`), not billable. It was updated in place. That 16:25 run used the receipt path of a pre-schema-3 run (before `5137f06f`), where an `already_current` Form result also mirrors. Under schema 3 direct apply, the same catch-up would wait for an applied Form change or a webhook (finding 2).

## 10. Rules and tests

Executable coverage is rolled into [COVERAGE.md](https://github.com/jbell-rusty-vantage/vantage-movers-server/blob/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs/knowledge/lead-lifecycle/COVERAGE.md#tests) (Appendix E).
