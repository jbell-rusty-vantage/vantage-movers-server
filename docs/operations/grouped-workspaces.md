---
type: Reference
title: Grouped Admin workspace contracts
description: Signed field verification, registry identities and website traffic.
status: active
tags: [admin, insights, sheet-sync, operations-registry]
---

# Systems, Setup and website traffic contracts

All paths below are relative to /api/v1/admin. Preserve the main API secret and signed dashboard actor gates. No new cron, automatic sheet repair or production backfill is required.

## Systems

- GET sheet-sync/queue adds view=stuck to the sanitized dashboard job reader. This subset of awaiting uses processing jobs with updatedAt more than 15 minutes ago, the capacity reader's threshold.
- POST sheet-sync/verify is an Owner-only explicit read. The existing contains schema caps the request at 25 IDs of one model. [Linked checks](../../src/services/googleSheets/verifyFields.ts) bound link resolution to two hops, share tab reads and request evidence columns with headers. A missing or incompatible header is unavailable. Results carry saved status, current row numbers and discrepancy names. No cell values or customer names are returned. The older membership-only contains endpoint remains available.
- Compare the [sheet workflow](sheet-sync-code-map.md) and [fixtures](../../src/services/googleSheets/verifyFields.test.ts). A job result, a stored position and a current field match answer different questions. Absence of a historical receipt does not identify a failed write.

## Registry

- GET operations-registry/identities lists active agents and companies for signed Owner and Admin. Adding kind and id returns the private thumbnail for the current reference. Owner PATCH uses the previous reference as an optimistic lock and writes the new reference and registry change in one transaction. One image_ref per agent or source company covers both feed channels. Initials need no storage.
- The [storage service](../../src/services/operationsRegistry/identities.ts) keeps one private thumbnail per entity in registry_thumbnails, keyed by entity type and ID. JPEG data is capped at 48 KiB before base64 encoding. Replacing or clearing the image updates the single thumbnail, reference and audit together. Only the reference is audited. No additional storage credential is needed.
- GET booking-lead-reconciliations/pending-count is a signed Owner-only count for the retirement inventory. No customer fields are exposed. The employee submission and reconciliation services remain active for a separate migration.

## Insights

- Signed Owner and Admin GET insights/websites accepts unit=day, week, month or year and an optional date (YYYY-MM-DD). [Window logic](../../src/services/insights/workspace.ts) uses America/New_York and Monday weeks. The Systems page in Admin reads it.
- [Website metrics](../../src/services/insights/websites.ts) map internal source_company_site values to main and partner properties. Configure WEB_ANALYTICS_TOKEN, WEB_ANALYTICS_MAIN_PROJECT_ID, WEB_ANALYTICS_PARTNERS_PROJECT_ID and WEB_ANALYTICS_TEAM_ID for the Vantage team. The [Web Analytics aggregate API](https://vercel.com/docs/analytics/web-analytics-api) supplies production visitors and pageviews. Visits are visitors, not sessions. Partner traffic is scoped to the landing path. [Speed Insights](https://vercel.com/docs/cli/metrics) checks the metrics catalog for p75 LCP and the dimensions necessary to distinguish each property. Missing permission, partial data or unsupported dimensions yield unavailable readings. Confirm project mappings and account coverage before relying on live values.
- The `insights/window` and `insights/reports` routes were removed on December 29, 2026. Admin had already dropped the page that used them. The one report still sent is the daily email from the `vantage-critical-alerts` repository. Among other reads it uses `insights/analytics`. Any old rows stay in the `insight_reports` collection.
- Before publishing Admin, verify the signed reads and role refusals against the deployed API. Do not create a live report or send email for smoke tests. Roll back Admin before the server and preserve additive data.
