---
type: Service
title: "Granot source-scoped identity (`granotLifecycle/identity`)"
description: Source-scoped Form/Call identity ladders. Read-only; consumed by the processor.
tags: [granot-lifecycle]
status: draft
stale_after: 2026-11-19
resource: src/services/granotLifecycle/identity.ts
applies_to:
  - src/services/granotLifecycle/identity.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/granotLifecycle/identity.ts
  - id: glossary
    resource: ../CONTEXT.md
    title: Platform glossary
  - id: adr-0001
    resource: ../docs/adr/0001-mongodb-system-of-record.md
generated:
  by: process:docs-keeper
  at: 2026-09-04T20:00:00Z
---
**Platform glossary:** [glossary](../../operations/shared-glossary.md)  
**Primary code:** `src/services/granotLifecycle/identity.ts`  
**Domain terms used:** [Granot Observation](../../operations/shared-glossary.md), [Granot Record Link](../../operations/shared-glossary.md), [Source Company](../../operations/shared-glossary.md), [Source Granularity](../../operations/shared-glossary.md), [Booking Lead Reconciliation Case](../../operations/shared-glossary.md), [Active Agent](../../operations/shared-glossary.md)

# Granot source-scoped identity (`granotLifecycle/identity`)

**Role:** Read-only identity half of S09. After reviewed Registry policy resolves as `source_scoped_lead`, run the Form or Call ladder and return deterministic candidates, conflicts, Agent assertion, and Booking context. This module creates no Decision, desired state, Lead/Booking/Cancellation write, case, discrepancy, command, Change, outbox item, or notification.

**Stack:** callable module `identity.ts`. `sourcePolicy.ts` remains the sole Registry semantic resolver. The processor invokes this module after Registry policy and before desired-state planning. Capture, routes, and clients never select candidates. This module remains read-only.

## Public interface

- `resolveLeadIdentity({ observation, policy, policy_failure? }, store?)` — consume a persisted Observation projection and an already-resolved `SourcePolicySnapshot`.
- `createMongoLeadIdentityStore()` — production read store. Tests may inject a recording store. // pragma: allowlist secret
- Result fields `target_eligibility`, Agent suggestion, and Booking wrappers are in-memory only. Persisted Decision vocabulary stays `outcome`, `reason_code`, `match_method`, `target`, and `candidates`.
- Candidates contain IDs and reason codes only. Name, phone, email, address, Job, payload, and unmasked contact values never leave the module.

## Policy before any Lead lookup

Successful `source_scoped_lead` policy with Source Company, Source Granularity, and `selected_lead_model` is required before a Lead query. Missing/invalid/inactive scope, deferred disposition, and `policy_failure` return immediately without a global or scoped Lead search. Payload `type=AUTO` / `provider_context` is ignored. Client `expected_target` is not an input. `legacy_unknown` is never reinterpreted as a match signal.

`referral_booking` returns `outcome: "unmatched"`, `reason_code: "creation_policy_observation_only"`, `referral_leadless=true`, no Lead ladder, and no Lead search.

## Form sibling update (after the ladder, 2026-10-28)

The ladders stay per lane: a Form-source row searches only Form Leads, a Call-source row only Call Leads. After a Form Lead result (`applied`, `linked`, `created` or `already_current`, live writes only), `processor.ts` runs `callLeadFormSibling.ts` `mirrorFormLeadToCallSibling`. It mirrors the job, priority and receiver onto the same customer's qualified Call Lead and stamps `granot_form_sibling`. The Call Lead is found by an equivalent job, or by phone within the same Lead Source Company and 45 days; there must be exactly one non-duplicate Call Lead that is not a booking anchor. It is a separate canonical command: it writes no Decision, no Record Link, no Form Lead and no `last_accepted_granot_observation`, and it creates no Lead. A previously delivered Call (saved synced row number in Calls, Duplicate Calls or Bad Call Leads) nominates generic `call_lead.update` only for exported Job/receiver changes. Canonical reporting disposition and effective No-Sync choose the exclusive destination; never-delivered, unsupported and anchor Calls do not gain admission. Form Fill stays Duplicate Calls. Scheduled Estimates run the same update after an `applied`, `linked` or follow-up `already_current` Form row, so a Call that qualifies after its Form already holds the job catches up within an hour ([automation apply](automation-apply.md#follow-up-work-for-already-current-leads)). The loader stops before phone fallback once the eligible Job ladder decides. Booking intake prefers the Form Lead for a shared job (`employeeBookings/leadMatchEvaluator.ts` `preferFormLeadForSharedJob`). Status and open work: workspace `job-number-pending-investigation/FORM-SIBLING-UPDATE.md`.

## Form Lead ladder

1. Active `GranotRecordLink` by normalized Job Number.
2. Exact eligible non-duplicate `FormLead.ref_no` from `normalized_form_ref`.
3. If that value is a 24-character ObjectId hex, exact eligible non-duplicate `FormLead._id`.
4. Exact Source Company **and** Source Granularity contact match across current, `ingested_contact_snapshot`, and `granot_contact_snapshot` phone/email.
5. Otherwise `pending_match` / `ambiguous` / `conflict` / `unmatched`.

A job-only link is evidence and the ladder continues. A link with `lead_ref` is a target only when model, existence, restrictions, Job, and Source Scope agree; disagreement is a hard conflict and does not fall through to contact. Blank/`not provided` Form references are never queried. Exact identity with missing or conflicting canonical scope is `conflict` / `source_scope_conflict`. Conflicting nonempty Jobs are `conflict` / `job_number_conflict`. Leading letter prefixes on an otherwise identical digit core (`P5562366` / `5562366`, `RF5555313` / `5555313`) are the same Job; Record Link, Call Job, and Booking lookups use that equivalence.

Duplicate Form Leads are ineligible (`duplicate_form_lead_ineligible`). They post to Granot since December 28, 2026, so Granot can open its own job for one. Contact matching gives that job to the eligible original. When the original is Bad and only the repeat matches, the result is `unmatched` / `duplicate_form_lead_ineligible`, which blocks creating another Form Lead. A Bad Form Lead may be returned only from Record Link / ref / ObjectId with `priority_only` / `bad_form_lead_priority_only`. Bad Leads are excluded from contact matching, Agent suggestion, Booking suggestion, and creation. `bad_lead` is never cleared.

The Form contact match `$or`s six paths. Each has an index (`form_lead_attach_*` for the three phones, `email_1`, and the sparse `form_lead_ingested_contact_email` and `form_lead_granot_contact_email` added on November 20), so it plans an index union of point lookups. Before the two email indexes, it scanned the whole Lead Source scope: about 3,090 keys for 0 returned, at about 180 ms. Same Lead found through current and immutable contact values is one candidate. Zero eligible contact candidates do not guess. More than one distinct eligible candidate is `ambiguous` / `multiple_eligible_matches`.

## Call Lead ladder

1. Active Record Link by normalized Job Number. A unique link target returns here and skips the phone rung.
2. Prefix-equivalent `CallLead.normalized_job_no` inside the resolved Source Granularity. A unique Job target returns here and skips the phone rung.
3. Source Granularity plus normalized phone across current phone and immutable ingested phone — only when no unique Job/link target exists, and only non-duplicate Call Leads are eligible. Duplicate siblings cannot compete with the eligible Lead or receive a new Job through phone matching. The canonical synchronization command rechecks this eligibility inside its transaction.
4. Otherwise pending/ambiguous/conflict/unmatched.

Match methods: `granot_record_link`, `form_ref_no_exact`, `form_mongo_id_compatibility`, `call_job_no_exact`, `booking_job_no_exact`, `source_scoped_contact`. Linked success reason is `record_link_confirmed`.

Job and contact queries always include `source_granularity_id`. Duplicate Call Leads remain readable. Unique Call Job or Record Link does not compare against a competing phone Lead; there is no Call Job-vs-other-ANI `job_number_conflict`. Conflicting nonempty Jobs still conflict. Multiple same-rung Call candidates are **`conflict` / `multiple_eligible_matches`** (not `ambiguous`). Form exact-ladder multiple eligible is also `conflict` / `multiple_eligible_matches`; Form contact multi-match is `ambiguous`. Call phone matching uses current `normalized_phone_number` plus `ingested_contact_snapshot` only (`findCallLeadsByScopedPhone` does not query Call `granot_contact_snapshot`). Desk Call `q` is different — see [`lead-browse.md`](../services/lead-browse.md). Current and immutable phones are alternative evidence for one Lead. Booking-owner scope miss: Form → `ambiguous` / `record_link_conflict`; Call → `conflict` / `record_link_conflict`.

## Agent assertion

Preserve `user_raw` and `rep_raw`. Normalize nonempty values with the Operations Registry Granot username normalizer. Equal normalized values are one assertion. Different nonempty values yield `agent_assertion: "conflict"`, return no Agent, and do not block non-Agent identity. This module does **not** emit issue code `granot_agent_identity_conflict`. Zero or 2+ Agent rows for one username stay `agent_assertion: "single"` with no `agent`. Suggest an Agent only when exactly one active row matches `granot_identity.username` or compatibility `granot_crm_username`. Never call `applyGranotCrmUsernameReceiverMatch`. Never create, activate, verify, or mutate an Agent. Existing receiver overwrite is planned by Unit 15 and applied by Unit 18.

## Booking context

Resolve the unique current Booking by shared `normalizeJobNo` and prefix-equivalent Job lookup. Multiple current Bookings are `conflict` / `job_number_conflict`. An existing Booking Lead is deterministic owner context; disagreement with a ladder candidate is conflict evidence, not reassignment. A Booking without a Lead sets `booking_lead_reconciliation_required=true` and delegates to existing `BookingLeadReconciliationCase` — this module does not open or duplicate that workflow. Referral Bookings are intentionally leadless.

## Flags and later work

Identity is read-only. Processing remains true, shadow remains true, and all eight effect flags stay false. The processor consumes this resolver rather than reconstructing identity.

## Related

- Policy resolution: [`source-policy.md`](./source-policy.md)
- Processor consumes this resolver and does not reconstruct identity: [`processor.md`](./processor.md)
- Observation identity fields: [`normalization.md`](./normalization.md)


The committed sibling marker also wakes its related existing active/review Form through the durable Outreach EntityChange tail, closing the first-refresh-before-marker hold. The mirror remains best-effort post-commit; a tail cannot recover a marker never committed. See [Outreach lifecycle](../sales-outreach-lifecycle.md#granot-cadence-convergence-november-4) and [cadence acceptance](../../granot-automation-frequency/SPECIFICATION.md).
