---
type: Service
title: Form Lead Service
description: Create, update, and delete Form Leads, including duplicates, CRM Posting, and Sheet Sync tab routing.
tags: [form-lead, ingestion, crm-posting]
status: draft
stale_after: 2026-11-27
resource: src/services/leads/formLead.service.ts
applies_to:
  - src/services/leads/formLead.service.ts
  - src/services/leads/leadLocation.service.ts
  - src/services/leads/wordpressFormSubmissionReceipt.ts
  - src/models/WordpressFormSubmissionReceipt.ts
  - src/services/leads/leadIngestionProvenance.ts
  - src/services/leads/leadCplResolution.ts
  - src/services/leads/duplicateLead.service.ts
  - src/services/googleSheets/leadReportingTargets.ts
  - src/services/googleSheets/expectedSheetTabs.ts
  - src/services/crm/crm.service.ts
  - src/services/crm/formLeadPayload.ts
  - src/routes/v1.routes.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/leads/formLead.service.ts
  - id: glossary
    resource: ../CONTEXT.md
    title: Platform glossary
  - id: adr-0001
    resource: ../docs/adr/0001-mongodb-system-of-record.md
  - id: adr-0002
    resource: ../docs/adr/0002-granot-crm-post-despite-downstream-failures.md
generated:
  by: process:docs-keeper
  at: 2026-08-28T01:50:00Z
---
**Platform glossary:** [`../../../../CONTEXT.md`](../../../../CONTEXT.md)  
**Authority:** [Final Granot Lead Lifecycle specification](../../../scripts/prototypes/granot-lead-lifecycle/specs/FINAL-SPECIFICATION-GRANOT-LEAD-LIFECYCLE.md) for Granot identity; [`../../../../docs/adr/`](../../../../docs/adr/) for [0001 Mongo SoR](../../../../docs/adr/0001-mongodb-system-of-record.md) and [0002 CRM post survives failures](../../../../docs/adr/0002-granot-crm-post-despite-downstream-failures.md)
**Primary code:** `src/services/leads/formLead.service.ts`, `src/services/leads/leadLocation.service.ts`, `src/services/leads/wordpressFormSubmissionReceipt.ts`, `src/services/leads/leadIngestionProvenance.ts`, `src/services/leads/leadCplResolution.ts`, `src/services/crm/crm.service.ts`, `src/services/crm/formLeadPayload.ts`  
**Lifecycle pack:** the code-verified Reference for every Form minting, duplicate, bad and routing rule is [`../lead-lifecycle/README.md`](../lead-lifecycle/README.md) and [`../lead-lifecycle/form-leads.md`](../lead-lifecycle/form-leads.md) (verified at `9955430d`). Where this page and the pack differ, the pack wins.  
**Domain terms used:** [Form Lead Ingestion](../../../../CONTEXT.md), [Form Lead](../../../../CONTEXT.md), [Ingestion Origin](../../../../CONTEXT.md), [WordPress Form Submission Receipt](../../../../CONTEXT.md), [Duplicate Lead](../../../../CONTEXT.md), [No-Sync Lead](../../../../CONTEXT.md), [CRM Posting](../../../../CONTEXT.md), [Sheet Sync](../../../../CONTEXT.md), [Tracking Reference](../../../../CONTEXT.md), [Lead ID](../../../../CONTEXT.md), [Form Fill](../../../../CONTEXT.md), [Move Type](../../../../CONTEXT.md), [CPL](../../../../CONTEXT.md)

# Form Lead Service

**System of Record:** MongoDB `form_leads`. Owner reporting via **Sheet Sync** → **Master Sheets** (Source Company Sheets derive via import queries).

**Triggers:** `POST /api/v1/form-leads` via `runExistingCreateFormLead` + `deriveFormLeadIngestionOrigin` ([`domain-commands.md`](./domain-commands.md)); leftover public `ingestFormLead` (alias `createFormLead`) is not the HTTP path. `PATCH /api/v1/form-leads/:id` → `updateSourceOwnedLead` (`runExistingUpdateSourceOwnedLead`) → `correctFormLead` (legacy alias `updateFormLead`). Canonical ingest/admin wrappers call `beginFormLeadIngestion` / `correctFormLead` with the executor `{ session, now }` and `completeFormLeadIngestion` only after commit. Public routes still own `runSheetSyncWrite`. Admin Dashboard Manual tab posts this same create route with an owner actor so [Ingestion Origin](../../../../CONTEXT.md) is Vantage Admin.

Public `ingestFormLead` always assigns `ingestion_origin: "wordpress_form"` and forces a Mongo transaction when `sms_consent === true` and messaging is allowed in this runtime (`!TEST_MODE` or the test-mode allow flag), and whenever a `wordpress_submission_key` is present (`formLead.service.ts` L157–L161). Canonical wrappers pass `deriveFormLeadIngestionOrigin`: Best Relocation sheet → `best_relocation_sheet` (historical only: the executor refuses every new `external_sheet_ingestion` command since `226dba24`, `idempotency.ts` L86–L88); Granot lifecycle → `granot_lead_created`; `vantage_admin` + owner/admin actor → `vantage_admin`; `vantage_admin` + system/undefined actor → `wordpress_form`. An absent command origin maps to `wordpress_form`; other unproven origins throw (`leadIngestionProvenance.ts` L99–L110).

## Form Lead Ingestion — ingest (`ingestFormLead`)

| Step | What happens |
|------|----------------|
| 1. Normalize | Name, phone, **Source Company** (`resolveLeadSourceAssignment`), required location |
| 2. Derive | **Move Type** (`deriveFormLeadLocal` from pickup/delivery states: same known state is Local Move, different known states is Long Distance Move, and either side `not_found` is Local Move; the `best_relocation_sheet` `local` pass-through in `prepareTheQuoteForIngestion` is unreachable, because `runExistingCreateFormLead` forces `ingestion_source: undefined` (`existingWrites.ts` L119) and the schema refuses `local` without it), **CPL** snapshot (`resolveLeadCplSnapshot` → `operationsRegistry.resolveCpl`), Florida `timestamp`, **Tracking Reference** (`ref_no`, default `"not provided"`), `lid` (`generateLeadId` when omitted), `move_date` (`input.move_date ?? tx.now` on this create path), trusted `ingestion_origin`, immutable `ingested_contact_snapshot` / `ingested_move_snapshot` (`captured_at_ingestion`, same trusted `now`) |
| 3. **Duplicate Lead** check | `findDuplicateFormLeadMatch` — throws if Source Granularity is missing; same exact `source_granularity_id`; earlier non-duplicate Form Lead; same cohort around `2026-04-30T04:00:00.000Z` (pre-cutoff looks only before the event timestamp; on/after cutoff looks `[cutoff, event)`); normalized phone **or** email |
| 3b. [WordPress Form Submission Receipt](../../../../CONTEXT.md) | Authorized test path only — see **WordPress Form Submission Receipt** below. Capture runs **before** `FormLead.save`. Unauthorized / missing key / production DB: no receipt write; Lead create continues. |
| 4. Persist + Sheet Sync intent | Atomic in queued mode via `runSheetSyncWrite`: save Form Lead with `duplicate` flag; `post_to_granot` is stored as requested, for a duplicate too. `wordpress_submission_key` is stripped before persist. |
| 4b. Form Fill (non-duplicates only) | `markMatchingCallLeadsWithFormFill` reads Call Leads, not Form Leads. Source scope is `source_company`, or `$or` of `lead_source_company` and `source_company` when a Lead Source Company is set. Phone is re-checked after a `normalized_phone_number` or regex sieve. Only reporting-eligible Calls (`reportingEligibleCallLeadFilter`) are candidates, and only the first 25 by `_id` inline; `form_fill_work` (scheduled for every new Form) drains the rest. Leads already `form_fill: true` are excluded. Each flip sets `form_fill=true` and returns a `call_lead.form_fill.update` job for the caller to persist in the same txn. One `command_execution_id` covers every flip. |
| 4c. Enqueue | `source_lead` / `form_lead.create` unless persisted `no_sync === true` |
| 5. Post-commit | See **Delivery and recovery** below |

### Website sources

Every website form asks this server to post to Granot. It is their only path there.

| Page | `source_company` | `source_company_site` | Granot label |
|---|---|---|---|
| vantagemoves.com/ | `main_site` | `vantagequotes.com` | Main Site Forms |
| vantagemoves.com/top10 | `top10_leads` | `vantagemoves.com/top10` | Top10 Forms |
| vantagemoves.com/tbm | `tbm_leads` | `vantagequotes.com/tbm` | TBM Forms |
| vantagemoves.com/tbm-primes | `tbm_prime_leads` | `vantagequotes.com/tbm-primes` | TBM Prime Forms |
| vantagehomemovers.com | `main_site` | `vantagehomemovers.com` | Main Site Forms |

The old WordPress pages post to Granot through their own webhooks and send `post_to_granot: false` on purpose. The GetMovers page is retired (December 28, 2026); its source remains for history.

### Delivery and recovery

**Owner rule, 2026-12-28: every form that asks for Granot is posted there, and Granot handles repeats.** The duplicate flag only affects our own side (sheet tab, billing, messages, Form Fill).

A Form Lead with `post_to_granot: true` and its pending Granot delivery are written in the same canonical transaction. After commit, Granot is attempted before Sheets, messaging and reporting. Failures in those secondary steps are logged independently. The API exposes each integration's status.

**Website forms are answered before Granot (December 29, 2026).** For the pages above, the route returns 201 as soon as the lead commits. Granot, the text, Sheets and reporting then run in the same function through Vercel `waitUntil` (`formIntakeRecovery.ts:finishInBackground`), so a slow Granot no longer holds the visitor. The answer therefore says `crm_sync_status: pending`, never the final result; read `form_lead_granot_deliveries` for that. If the instance dies before the work starts, the five-minute drains pick up the pending Granot delivery and the pending text. If it dies mid-post, the claim is released after 15 minutes. WordPress, Admin, test and recovery-drain creates still finish everything before they answer.

The five-minute `/api/cron/form-intake-recovery` job sends pending work. Inline delivery and the job contend for one Mongo claim per lead. Granot answers a new lead with `<number>,0,OK,1,1` and a repeat with `<number>,15,DUPLICATE,1,1`. Both mean Granot has the customer, so both are `synced`; the reply is kept in `response`. Any other numbered receipt is a final refusal (`failed`). A timeout, connection error, throttle, HTTP error, error page or interrupted send is sent again, up to eight attempts over about three hours, even when the first POST may have arrived. After that the delivery is held for a person (`review`) in `form_lead_granot_deliveries`. Daily Operations records `exception.crm_failed` only at `failed` or `review`, never for an attempt that will be repeated. Existing leads without a delivery record are never bulk-posted.

One cron run takes at most 10 receipts and 20 deliveries, in parallel. With Granot timing out on every one it needs about four minutes, under the function's 800-second limit (measured December 28, 2026).

For the website forms above (`websiteGranotRecovery.ts:isWebsiteIntake`; Top 10 only until December 28, 2026), a validated, authenticated create that fails for any reason, including a permanent one such as an inactive source, first saves the submission to `form_intake_recovery` and attempts Granot independently. If Mongo is unavailable, a production Vercel Queue holds the submission for up to seven days. Its delivery worker posts to Granot without Mongo and hands a separate backfill message the original payload and gateway outcome. If queue publication also fails, the route attempts Granot directly. Only a reused idempotency key with other contents is returned as an error. The Granot label comes from the registry, or from the page's own fixed label when the registry refuses or cannot answer. An empty partner reference is preserved. When the lead can never be saved, its receipt keeps retrying Granot until that delivery settles, then waits for a person as `not_saved`.

**Alert.** `GET /api/v1/form-leads/granot-delivery-issues?since=<ISO time>` lists leads that will not reach Granot without a person: `refused` (final refusal), `unconfirmed` (held for review) and `not_saved` (recovery gave up). Deliveries still retrying are left out, and the answer holds no contact details. The `vantage-critical-alerts` project reads it every five minutes and emails each lead once, grouped by 15 minutes. Its daily report reads the same list, so a broken check shows there. The alert never sends or changes a lead.

A durable recovery returns HTTP 202 with `capture_status: queued`. `granot_only` means Granot confirmed acceptance while storage and queuing could not be confirmed. If all three fail, the route returns an error. Recovery reuses the original command and lead IDs. A confirmed gateway receipt suppresses a second post on Mongo backfill. After twelve failed Mongo processing attempts the recovery receipt is retained for manual review. Operators can locate exceptions by receipt ID and the `form_intake.*` events.

### WordPress Form Submission Receipt

`beginFormLeadIngestion` calls `captureWordpressReceiptThenCreateLead` before `FormLead.save`. This is Job Timeline source-assurance, not Granot lifecycle delivery. Collection `wordpress_form_submission_receipts` (`autoIndex: false`).

Write only when **all** of these hold:

- `ingestion_origin === "wordpress_form"`
- `TEST_MODE` and the connected database matches `^testvantagemovers(?:_[a-z0-9]+)?$`
- request supplied `wordpress_submission_key` (8–128). Never inferred from the Lead, `lid`, phone, email, payload, or **Tracking Reference**.

Fail closed: capture failure aborts Lead create. Attach after Lead persist is also fail-closed: attach failure throws and does not leave a retry that can create a second Form Lead. Same key + existing unattached receipt (`lead_ref` null): refuse another Lead create. Same key + existing `lead_ref` whose Lead still exists: reuse that Lead. No second receipt, Lead, Sheet Sync job, CRM Post, or EntityChange. Authorized capture with a submission key forces the Form Lead write onto the same Mongo transaction so insert + Lead + attach abort together. Unauthorized / missing key / production DB: no receipt write; Lead create continues; the detailed Job Number timeline stays on `WORDPRESS_RECEIPT_UNAVAILABLE` ([`job-number-timeline.md`](./job-number-timeline.md)).

Indexes are report-first: `migration:wordpress-form-submission-receipts` (retired command). Applied on `testvantagemovers` only. Production apply is refused in the CLI.

CRM Posting and Sheet Sync tables below are unchanged.

### CRM Posting

- When `post_to_granot`, Duplicate Leads included → `submitFormLeadToCrm`
- Granot payload `label` comes from Operations Registry `crm_label_snapshot` on the resolved source assignment. Request `crm_company_label` is logged as `requestedCompanyLabel` only; it is not persisted and does not set CRM `label`.
- Payload `leadno` = persisted **Tracking Reference** (`FormLead.ref_no`); Granot exposes it as the **Granot Form Reference** in `ref_no`. Exact `FormLead.ref_no` lookup is primary; a valid Mongo `_id`-shaped Granot `ref_no` is compatibility fallback only after the exact lookup misses. CRM wire names live in `formLeadPayload.ts` + `crm/types.ts`.
- Payload `servtypeid` = `102` (Long Distance Move) on every post, local moves included (Owner rule, 2026-12-29). He files every lead as long distance in Granot. Never derive it from `FormLead.local`.
- Caller-disabled posting → skip; emit `crm.form_lead.submit.skipped`

### CPL snapshot

Create/update store `cpl`, `cpl_rate_period`, `cpl_resolution_status` (`resolved` / `missing_rate` / `not_applicable`; Form paths never pass `duplicate`, so a Duplicate Form stores the full `resolved` rate and `duplicate_zero` is Call-only), `cpl_resolved_at`, and `cpl_resolution_version` via `leads/leadCplResolution.ts`. Authority is Operations Registry periods, not `cpl.ts` / `getCplForSource`. Missing coverage emits `lead.cpl.missing_rate`.

### Granot lifecycle boundary

CRM Posting is independent of webhook capture. Capture remains receipt-only ([`capture.md`](../granot-lifecycle/capture.md)). Authorized live `create_if_missing` Form creation is owned by `createLeadFromGranot` through the processor, not by `ingestFormLead` or public Zod ([`processor.md`](../granot-lifecycle/processor.md)). That command uses trusted Granot create validators (`post_to_granot=false`) and never CRM-posts. It derives `local` only from accepted origin/destination state facts and leaves `move_date` absent when the Observation has none; the model does not invent either fact. WordPress-created Form Leads that later match a Granot `lead_created` Observation stay on `synchronizeLeadFromGranot` and never mint a second Lead. Approved HTTP automation apply captures a `granot_http_automation` receipt and does not call `correctFormLead` ([`granot-http-collector.md`](./granot-http-collector.md), [`automation-apply.md`](../granot-lifecycle/automation-apply.md)). Ordinary Form Edit Lead still uses `PATCH /api/v1/form-leads/:id`.

## Sheet Sync tab routing (Form Lead)

The December 7 Owner rule supersedes the exclusive bad-form placement used for the November 3 historical reconciliation.

| Form state | Master Leads tabs |
| --- | --- |
| Bad reason `duplicate_form`, or trusted historical Duplicate / Duplicate Form(s) | Duplicate Forms |
| Any other bad reason, including a hidden, duplicate, booked or cancelled form | Forms and Bad Form Leads |
| Ordinary syncable form | Forms, or Duplicate Forms when the duplicate flag is set |

Column U is Bad Lead. The Duplicate Forms reason has the same display label on the sheet and in Admin. Both writers upsert each required tab by Mongo ID before removing stale membership. Clearing the canonical reason exposes any trusted historical review. Ordinary routing resumes when neither remains.

`legacy_bad_tab` is the lossless migration-only reason for a row observed on a
legacy bad-lead surface when no trustworthy specific reason exists. It is not
derived from cell color. Canonical mark-bad guards still reject Duplicate, Booked and Cancelled Forms. The protected external review fact is independent and can select the historical bad-form placement without changing those canonical lifecycle fields.

Job: `resource: source_lead`, `operation: form_lead.create` | `form_lead.update`. Delete: tombstone `delete_source_lead` / `delete_form_lead`.

Manual / `vantage_admin` create defaults [No-Sync Lead](../../../../CONTEXT.md) (`input.no_sync ?? true` via `noSyncOnCreate`). Other origins persist `false` and ignore client `true`. Create with `no_sync: true` skips the `form_lead.create` outbox. Owner PATCH `no_sync` is `updateSourceOwnedLead`. Ordinary No-Sync skips upserts and cleans all three Form destinations, including transitional titles and stale bad rows after a fact is cleared. Duplicate Forms still project to Duplicate Forms; bad Forms follow the reason-based routing above. Owner UI copy is Hide / Show / Hidden from Master Leads and never prints `no_sync`.

## Correction (`correctFormLead`)

- Re-normalizes provided fields. Strips forbidden lifecycle fields (`omitForbiddenLeadLifecycleFields`).
- Re-derives **Move Type** only when pickup/delivery zip or state is in the patch (`deriveFormLeadLocal`: either side `not_found` is Local Move). Recomputes the **CPL** snapshot only when source-affecting fields change, `lead_source_company` is missing, or `timestamp` is patched.
- Optional `receiver_agent` (+ `receiver_agent_source` / snapshots) via Operations Registry agent lookup. Missing agent → 404. The source enum includes `granot_username_match`; existing extension writes still store `extension_crm_username_match`, which remains readable.
- **Blocked:** `quoted` / `cubic_feet` / `receiver_agent_source === "extension_crm_username_match"` on Duplicate Leads (one ConflictError); any `bad_lead` key (setting **or clearing** it) on duplicate, Booked, or Cancelled leads.
- `options.expected` miss or Mongoose `VersionError` → ConflictError `preview_drift` ("reload before applying").
- No field changes → return the lead and skip Sheet Sync.
- Otherwise saves + enqueues attached **Booking Chain** refresh (`form_lead.update`). Missing CPL after save emits `lead.cpl.missing_rate`.

## Read / delete

| Function | Behavior |
|----------|----------|
| `findFormLeadForEnrichment` | Extension lookup; projected identity/quote/location/receiver fields only; **404 if missing or Duplicate Lead** (not an enrichment target) |
| `listRecentFormLeads` | Last 200 by `createdAt` |
| `deleteFormLead` (`DELETE /api/v1/form-leads/:id` → `beginFormLeadRemoval`; `removeFormLead` is an unused alias) | `cascade=true` required when Booked; queued mode uses Sheet Sync tombstone (`duplicate` preserved for correct tab delete) |

## Invariants

| Rule | Detail |
|------|--------|
| Duplicate Form Leads | Always saved; Sheet Sync selects `Duplicate Forms` unless canonical/trusted imported bad evidence selects the reason-based destinations above. The duplicate flag is preserved. CRM-posted like any other form since December 28, 2026. |
| Unknown-state Move Type | Either pickup or delivery `not_found` → Local Move (`deriveFormLeadLocal`). Call Leads still use optional location / `deriveLocal`. |
| Form Fill | Inline at create for a non-duplicate Form (first 25 Calls), plus durable `form_fill_work`, which is also rescheduled whenever a Form EntityChange touches `phone_number`, source fields or `duplicate` (`entityChange.ts` L418–L421). The drain skips duplicate Forms. Deleting a Form does not un-flip Calls. |
| Helpers | Do not bypass Source Company, location, duplicate, or Sheet Sync scheduling |
| `sms_consent` | Boolean or `"true"`/`"false"` at the route; only parsed `true` creates a Lead Message. Duplicate leads record a skipped message; false/missing creates no message. |
| Lifecycle revision | `domain_revision` defaults to `0`. `change_history_started_at` is a write-once server boundary. Public/admin DTOs cannot set revision metadata. Canonical create/update/delete routes persist an append-only `EntityChange` and stamp `last_change_*` in the executor transaction. |
| Ingestion Origin | Server-assigned and immutable. Public `ingestFormLead` always stores `wordpress_form`. Canonical `deriveFormLeadIngestionOrigin`: Best Relocation sheet → `best_relocation_sheet`; Granot lifecycle → `granot_lead_created`; `vantage_admin` + owner/admin actor → `vantage_admin`; `vantage_admin` + system/undefined actor → `wordpress_form`; an absent origin → `wordpress_form`. Other unproven origins throw (`leadIngestionProvenance.ts` L99–L110). `createLeadFromGranot` assigns `granot_lead_created` and forces `post_to_granot=false`. Exception: `createAndAttachReconciliationFormLead` (Owner booking-reconciliation `create_and_attach`) inserts a Form with no `ingestion_origin` and no ingested snapshots (`bookingLeadAttachment.service.ts` L165–L175); production has no such Form as of 2026-11-20. Clients cannot set `ingestion_origin`. Historical rows without durable proof receive `legacy_unknown` from the Lead provenance migration only; labels and `ref_no` never decide origin. |
| Immutable creation evidence | New Form Leads persist `ingested_contact_snapshot` and `ingested_move_snapshot` in the create transaction. Later Granot evidence cannot overwrite them. Missing historical snapshots may be labeled `legacy_baseline` from current fields only; `captured_at_ingestion` is never rewritten. `granot_contact_snapshot` is a separate field. |
| Admin display and any-known-contact search | Admin `/form-leads` and `/duplicate-form-leads` keep Name / Phone as Form submitted and show a Granot contact chip when `granot_contact_snapshot` exists (`Differs from form` when `differs_from_ingested === true`). A separate `Updated in Granot` label indicates that a previously known Granot detail changed after matching. The form comparison flag is stamped with the planner's semantic contact compare (US phone digits, email case, name capitalization/whitespace, and name-only vs the same first/last peel). Detail adds a Contacts section (Form submitted live fields + Granot card). Admin browse, Admin typeahead, and extension `GET /form-leads` match name / email / phone across live + ingested + Granot contact paths. Writes, edit DTOs, and scored `POST /form-leads/search` are unchanged. |
| WordPress Form Submission Receipt | Independent ingress fact, not a Lead and not a Granot Observation Receipt. Capture-before-create on the authorized test path only. Capture and attach after persist are fail-closed. Same key + unattached receipt (`lead_ref` null) refuses a second Lead; same key + existing `lead_ref` reuses that Lead. Authorized capture with a submission key forces `runSheetSyncWrite({ forceTransaction: true })`. Field stripped before persist. |
| Form Job Number / sparse move facts | Additive `job_no` / `normalized_job_no` via existing `normalizeJobNo`. This is not **Tracking Reference**. CRM Posting still sends `FormLead.ref_no` as `leadno`. The model allows absent `move_size` / `move_date` so trusted Granot creation can preserve absence. This service's `beginFormLeadIngestion` still writes `move_date: input.move_date ?? tx.now`. A legacy CRM payload built from an absent stored date emits an empty `movedte` instead of inventing today. |

Lead Messaging owner invariants live in [`lead-messaging.md`](./lead-messaging.md).
Form create persists intent only when `sms_consent` is parsed `true`; duplicates
record a skipped row; dispatch runs after commit and cannot fail the 201.

## Diagnostic log keys (create)

Structured logger `msg` keys; nothing is persisted to Mongo (the Operational Events ledger was retired).

- `lead.form.created`
- `lead.form.duplicate_detected` (warn, when Duplicate Lead)
- `lead.form.call_leads_marked_form_fill` (when Call Leads flipped)
- `crm.form_lead.submit.skipped` (when CRM Posting skipped)

## Related services

- [`call-lead.md`](./call-lead.md) — Form Fill on Call Lead create; Call Lead Ingestion
- [`operations-registry.md`](./operations-registry.md) — CPL periods + agent lookup
- [`sheet-sync.md`](./sheet-sync.md) — outbox, drainer, job shapes
- [`google-sheets.md`](./google-sheets.md) — tab routing, Master vs Source Company Sheet writes
- [`job-number-timeline.md`](./job-number-timeline.md) — detailed assembly only: WordPress `source_received` when a receipt row is loaded; `WORDPRESS_RECEIPT_UNAVAILABLE` until WordPress ingress. The Owner HTTP read serves milestones and does not load WordPress receipts
- [`capture.md`](../granot-lifecycle/capture.md) — webhook receipts (no Form Lead writes)
- [`processor.md`](../granot-lifecycle/processor.md) — authorized Granot Form create and matched-Lead sync
- [`identity.md`](../granot-lifecycle/identity.md) — source-scoped Form ladder reads `ref_no`, snapshots, Duplicate/Bad eligibility; no Form Lead writes
- [`automation-apply.md`](../granot-lifecycle/automation-apply.md) — HTTP automation apply captures receipts; does not call `correctFormLead`

## Related rules

- [`form-lead-granot-crm.mdc`](../../../.cursor/rules/form-lead-granot-crm.mdc) — CRM Posting payload and posting flow
- [`sheet-sync-process.mdc`](../../../.cursor/rules/sheet-sync-process.mdc) — outbox modes, drainer, quotas


The final Best Relocation review command (`reconcileExternalSheetReviewV1`, deleted with the import code in `226dba24`; historical November 4 only) derived a protected `external_sheet_review` from captured source cells. Eligible historical notes follow the current reason-based routing above. In the Bad Lead column duplicate reason labels are normalized. Other imported notes are retained as inert text with a leading apostrophe (`formLeadRow.ts:formBadReasonCell` L55–L63). Public mark-bad guards remain unchanged. New final-import Forms cannot post to Granot, send confirmation messages, or enter automatic Outreach; existing Leads and official outcomes remain intact. The bounded Owner-return run has completed with independent physical delivery and replay proof; the retired connection blocks further application.


**November 4 Call parity review:** [canonical billing policy](../../call-lead-billing.md#form-fill-convergence-and-final-evidence-ordering) owns company-scoped Form Fill, bounded transactional follow-up and final-result ordering. Reporting exclusions remain separate from Booking/Cancellation reporting and Desk eligibility. [Evidence and release limits](../../call-billing-review-2026-11-04.md).
