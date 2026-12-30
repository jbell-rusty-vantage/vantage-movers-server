---
type: Service
title: Operations Registry
description: Owner-managed operational configuration for catalog, sources, CPL, inbound routes, and Granot CRM sources.
tags: [operations-registry, cpl, catalog]
status: current
stale_after: 2027-03-31
resource: src/services/operationsRegistry/
applies_to:
  - src/services/operationsRegistry/
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/operationsRegistry/
  - id: glossary
    resource: docs/operations/shared-glossary.md
    title: Platform glossary
generated:
  by: process:okf-docs-conversion
  at: 2026-09-02T18:00:00Z
---
**Platform glossary:** [glossary](../../operations/shared-glossary.md)  
**Primary code:** `src/services/operationsRegistry/`  
**Source connection and Owner UI specification:** `../../operations-registry-source-connections-owner-ui-specification.md`

# Operations Registry

**System of Record:** production MongoDB `vantagemovers` catalog collections. // pragma: allowlist secret

**Role:** Owner-managed operational configuration with lifecycle rules, deterministic resolution, dependency previews, signed actor authorization, and transactional mutation history.

## Catalog lifecycle

- Agent, Merchant, Source Company, and Source Granularity records are deactivated, never deleted.
- Default lists and automatic matching use active records only. Owner correction workflows may explicitly include inactive records.
- Agent and Merchant renames preserve the prior normalized name as an alias. Existing Booking and Lead snapshots are not rewritten.
- An Owner may set or correct a Granot username on an Agent; usernames remain globally unique. Nested `granot_identity` is authoritative; the legacy flat username remains a temporary fallback. Changing a username resets verification.

## Source attribution

- `company_slug` and `granularity_key` are immutable.
- Exact granularity key, CRM label, and source-site identifiers must resolve uniquely among active records for the requested Lead Channel.
- Fallback aliases use highest priority. Equal-priority ambiguity fails and logs an actionable structured event.
- Active channel defaults belong to the same active Source Company and point to an active same-channel Source Granularity.
- A current default cannot be deactivated without a same-command replacement or explicit removal of automatic channel use.
- Source Company projection mode defaults to `derived_import`; `direct_write` requires complete workbook metadata and does not itself enable Sheet Sync writes.
- Employee Booking validation and production admin facets read first-class // pragma: allowlist secret
  Source Granularities. Embedded arrays are migration/rollback evidence only.

## CPL, catalog, and RingCentral (same folder)

- `cplSchedule.ts` — authoritative CPL periods + `resolveCpl` / `resolveCplFromPeriods`. Lead writes go through `leads/leadCplResolution.ts`.
- `cplCorrections.ts` — owner correction jobs against stored lead snapshots.
- Readers price leads live from these periods ([`insights.md`](./insights.md) `pricing.ts`), so a saved schedule changes Insights, Today and the Desk at once. `insertPeriods` writes a dated change's two periods with `{ session, ordered: true }` (2026-10-06: without it Mongoose refused the save with "Cannot call `create()` with a session and multiple documents unless `ordered: true` is set"; replica proof `ops/insights/cpl-schedule.replica.ts`).
- `catalogRegistry.ts` — Agent/Merchant mutations used by the catalog facade.
- `ringCentralRegistry.ts` / `ringCentralValidation.ts` — inbound-route snapshot used at Call Qualification time. Assignment DTOs include Lead Source / Feed labels (`lead_source_name`, `lead_source_company_slug`, `feed_display_name`). Dependency preview no longer returns `can_deactivate`.
- HTTP: registry overview/health/changes routes in `v1.routes.ts`; catalog in `catalog-admin.routes.ts`; CPL in `cpl-admin.routes.ts`; source companies, granularities, Granot sources and label mappings in `lead-sources-admin.routes.ts`; inbound numbers in `ringcentral-registry.routes.ts`. Mutations require a signed Owner actor.
- `labelMappings.ts` — Owner-only create/activate/deactivate for `lead_source_label_mappings`. Sheet and legacy labels resolve collection-first (`resolveSheetOrLegacyLabel`); `SOURCE_LABEL_TO_COMPANY` is an instrumented fallback that logs `operations_registry.compatibility_read` and counts it in process-local runtime telemetry. Correction is deactivate + create. Audit entity type is `source_label_mapping`. Report-first inventory is `migrations:operations-registry-label-mappings` (retired command). Stored destination fields remain `source_company` / `source_granularity`.
- Owner-facing wording is checked in Admin (`vantage-admin/lib/operations-registry/ownerLanguageDeck.ts`): no implementation terms such as `granularity`, `lifecycle` or `route_key` in what the Owner reads. Database fields stay `source_company` / `source_granularity`.
- `ownerGranotNames.ts` — Owner create translation (`OwnerGranotNameCommand`) for `POST /api/v1/admin/granot-crm-sources`. Accepts `when_lead_arrives: create_if_missing`. Best Relocation is always `link_only`. Mapped inbound families stay `link_only` unless a later Owner command says otherwise; Call Qualification remains their Call Lead qualifier. Derives `crm_origin`, `workspace_slug`, and the Lead Source from the Feed; clients cannot submit `normalized_granot_label`. New rows are inactive (`enabled` / `lifecycle_enabled` false). SMS is not written on create. `validateGranotCrmSourceSemantics` wins if translation disagrees.
- `leadSourceSetup.ts` — atomic Owner setup (`POST /api/v1/admin/operations-registry/lead-source-setups` and `/preview`). One transaction: inactive Source Company + Source Granularity + optional Granot name. Returns a readiness plan. Optional Granot name is created inactive with texting unset.
- `queries/leadSourceProjection.ts` — aggregate Owner reads (`GET /api/v1/admin/operations-registry/lead-sources` and `/:id`). Feeds, accepted labels, Granot landings, inbound numbers, CPL readiness, and translated findings. Does not invent stored identifiers.
- `queries/findingTranslation.ts` — every health code `queries/health.ts` can emit has an Owner row. Unknown codes surface as themselves; never dropped.
- `granotCrmSources.ts` — Owner-only create/update/enable-disable for `GranotCrmSource` lifecycle semantics. Mutation and one `granot_crm_source` `OperationsRegistryChange` share a transaction; policy/list/health cache keys invalidate only after commit. Leaving `create_if_missing` turns `outbound_sms.enabled` off in the same `createOrUpdateGranotCrmSource` mutation (`deactivation_reason=lead_created_policy_changed_from_create_if_missing`). Stored `daily_cap` is preserved, not rewritten. Unreviewed rows stay disabled/deferred/observation-only. Runtime resolution lives in `granotLifecycle/sourcePolicy.ts`, not here.
- `crmSourceOutboundSms.ts` — Owner-only `GranotCrmSource.outbound_sms` command. Enabling requires `lead_created_policy=create_if_missing` and a recorded consent basis. Template or consent-basis changes force the text off. Owner command and `OwnerOutboundSmsView` do not include `daily_cap`; the stored field remains and is copied through on write. Audit entity type is `granot_crm_source_sms_policy`. Sending is a post-commit Lead Message side effect, not a Registry write. `create_if_missing` does not send texts. Default backfill is `migration:granot-crm-source-outbound-sms` (retired command). Best Relocation enable is `migration:granot-crm-source-sms-best-relocation` (retired command). Paid Overflow create + SMS enable is `migration:paid-overflow-source` (retired command). Which sources create or text in Production is live data: read it in Admin → Setup → Lead sources, not here.
- Source policies: `lead_created_policy` has exactly three values (`link_only` | `create_if_missing` | `observation_only`). Paid Overflow was set up as `create_if_missing`. Best Relocation is forced to `link_only` in code (`models/bestRelocationRetirement.ts`), whatever the row says. The other Form and inbound sources were reviewed as `link_only`, Referral is `referral_booking` / `observation_only`, and Auto is deferred. The rows are live data, so check Setup → Lead sources before relying on one. Creation happens only on a `lead_created` webhook, for a Form Lead ([source policy](../granot-lifecycle/source-policy.md)). Customer text is a separate `outbound_sms` command.
- `granotCrmSourceProjections.ts` projects dependency labels, lifecycle routes, dependency status and latest audit metadata for the Admin list and detail views.
- HTTP: `GET/POST/PATCH /api/v1/admin/granot-crm-sources` and `PATCH .../:id/activation` plus `PATCH .../:id/outbound-sms`. Owner create is `ownerGranotNames` (`when_lead_arrives` may be `create_if_missing`). Reads Owner/Admin; mutations signed Owner. Clients cannot submit `normalized_granot_label`. Aggregate reads: `GET /api/v1/admin/operations-registry/lead-sources` and `/:id`. Atomic setup: `POST /api/v1/admin/operations-registry/lead-source-setups` and `/preview`. Label mappings: `GET/POST /api/v1/admin/source-label-mappings` and `PATCH .../:id/activation`.
- Health (`queries/health.ts`): label-mapping destination/collision findings; Granot destination, route-shape, and normalized-label collision; SMS gate inconsistency (`registry.granot_sms_gate_inconsistent`); stored `daily_cap` > 0 is `registry.granot_sms_daily_cap_configured` (not a working safety control); compatibility reads are counted per server instance since it started (`registry.compatibility_reads_remaining`, evidence `observation_scope: "server_instance"`, `full_count_log_key`); cross-instance totals come from log search on `operations_registry.compatibility_read`. The copy never claims a removal gate: a zero on one instance does not prove the static list is unused. Source-resolution failures are logged (`operations_registry.source_resolution_ambiguous` / `_not_found`) and no longer produce a Health finding. Static maps, embedded granularities, indexes, and stored `daily_cap` remain — do not treat §9.8 removals as done.

## Authorization and audit

- Approved signed dashboard roles may read. Only a verified Owner may mutate.
- Domain mutation and Registry Change insert commit in one transaction. Cache invalidation runs after commit.
- Registry Changes are authoritative successful mutation history. Failures, ambiguity, drift, and migration outcomes are structured logger lines (the persisted Operational Events ledger was retired in the 2026-10 server/admin slimming).

## Related

- [`catalog.md`](./catalog.md) — public catalog facade
- [`form-lead.md`](./form-lead.md) / [`call-lead.md`](./call-lead.md) — lead CPL snapshots
- [`source-policy.md`](../granot-lifecycle/source-policy.md) — runtime semantic read of reviewed Registry policy
- [`operations-registry.mdc`](../../../.cursor/rules/operations-registry.mdc), [`cpl-operations.mdc`](../../../.cursor/rules/cpl-operations.mdc)
