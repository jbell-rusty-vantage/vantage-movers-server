---
type: Service
title: Analytics Service
description: The two remaining admin analytics reads (summary for the daily Owner report, overview for Today › Money), production database only.
tags: [analytics, reporting]
status: draft
stale_after: 2027-03-18
resource: src/services/analytics/
applies_to:
  - src/services/analytics/analytics.service.ts
  - src/services/analytics/analyticsFilters.ts
  - src/services/analytics/overview.service.ts
  - src/services/analytics/leadCost.service.ts
  - src/services/analytics/summary.service.ts
  - src/services/analytics/agentPerformance.service.ts
  - src/services/analytics/sourceHierarchy.ts
  - src/validation/v1/analytics.validation.ts
  - src/routes/v1.routes.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/analytics/
  - id: glossary
    resource: ../CONTEXT.md
    title: Platform glossary
  - id: adr-0001
    resource: ../docs/adr/0001-mongodb-system-of-record.md
generated:
  by: process:okf-docs-optimization
  at: 2026-08-22T04:51:00Z
---
**Platform glossary:** [`../../../../CONTEXT.md`](../../../../CONTEXT.md)  
**ADRs:** [`../../../../docs/adr/`](../../../../docs/adr/) — [0001 Mongo SoR](../../../../docs/adr/0001-mongodb-system-of-record.md)  
**Primary code:** `src/services/analytics/`  
**Domain terms used:** [Analytics](../../../../CONTEXT.md), [Lead Message](../../../../CONTEXT.md), [System of Record](../../../../CONTEXT.md), [CPL](../../../../CONTEXT.md), [Source Company](../../../../CONTEXT.md), [Agent Allocation](../../../../CONTEXT.md), [Cancellation](../../../../CONTEXT.md), [Reporting Sheets](../../../../CONTEXT.md)

# Analytics Service

> **Retirement (2026-12-18):** Admin has no Insights workspace. The Owner uses his own dashboard over the Master Sheets
> and his Booked Deals (Form Responses) sheet, and the MCP server's Insights read ([`insights.md`](./insights.md)).
> Fourteen analytics reports and the analytics CSV export were removed because nothing called them. Two reads remain.
> Workspace plan: `VANTAGE-LEAD-BOOKING-PLAN.md` (workspace root, outside this repo). Before retiring another admin read,
> search `vantage-critical-alerts` and `vantage-movers-mcp` for callers.

**System of Record:** read-only MongoDB aggregations over the production Form Lead, Call Lead, Booking and Cancellation collections. No Sheets, no writes, no Sheet Sync. The historical database was retired in the 2026-10 slimming (SLIM-03). // pragma: allowlist secret

**Not this module:** Ring Central call analytics reconciliation (`ringcentral/analytics-reconcile.service.ts`) — count-only; must not create Call Leads.

## HTTP entry points

| Route | Handler | Caller |
|-------|---------|--------|
| `GET /api/v1/admin/analytics/summary` | `getAnalyticsReport("summary", query)` → `{ report, generated_at, data }` | `vantage-critical-alerts` daily Owner report (`lib/report/sources.js`), which reads the wrapped shape |
| `GET /api/v1/admin/analytics/overview` | `getOverviewReport` (`overviewQuerySchema`: transitional scope only) | Admin Today › Money (`fetchOverviewReport`) |

Admin auth (same family as browse and search). `analyticsReportSchema` is now `z.enum(["summary"])`. Handlers validate the query before connecting to Mongo. Removed on 2026-12-18: `GET /api/v1/admin/analytics/{revenue-trend, source-company-performance, agent-performance, booking-cancellation-ratio, source-company-funnel, cancellation-reasons, lead-source-performance, local-vs-long-distance, geographic-lanes, pickup-state-performance, delivery-state-performance, receiver-agent-performance, receiver-agent-trend, receiver-agent-source-breakdown, sms-successfully-sent-then-booked}` and `GET /api/v1/admin/exports/analytics/:report.csv`. Their last bodies are in git history before the retirement commit.

## Query filters (`analyticsQuerySchema`, summary only)

`.strip()`. `lead_type` `form`/`call` → `FormLead`/`CallLead`.

| Param | Effect |
|-------|--------|
| `database_scope` | Transitional: omitted or `production` only; `historical` / `combined` return 400 | // pragma: allowlist secret
| `from` / `to` | Date range. Leads use `timestamp`, bookings `book_date`, cancellations `cancel_date`. |
| `source_company` | Compatibility only. Alias-aware exact regex set. Not applied when `source_granularity_key` is set. |
| `source_granularity_key` | Bookings and cancellations: `sourceGranularityMatch`. Leads: `leadMatchForQuery` loads the Filter Catalog, then exact-matches key, snapshot, submitted `source_company` and catalog id. |
| `source`, `agent`, `merchant`, `local`, `lead_type` | Booking and cancellation field filters, as before |

## Shared pipeline helpers (`analyticsFilters.ts`)

**`bookedLeadPrefix`:** leading `$match` on booking fields → `$lookup` form + call on `lead_ref` → derived source fields + `is_cancelled` → optional company or granularity `$match`.

**`derived_source_company` order (tested):** employee snapshot → form `source_company` → call `source_company` → form label snapshot → call label snapshot → booking `source` → `"unknown"`.

**`leadMatchForQuery` / `leadMatch`:** timestamp range, local, leftover `source_company` variants when the dropdown is unset, otherwise exact key, snapshot, submitted `source_company` or catalog id, plus the lead_type exclusion. Callers: `summary`, `leadCost`.

## Report semantics

**Summary** — `countDocuments` form and call; booking deposit and binder plus `is_cancelled` count; separate cancelled-collection `cancellations` and refund. `active_bookings = max(bookings - cancelled_bookings, 0)`. `booking_rate = bookings / (form + call)`.

**Overview** (`overview.service.ts`):
- **All time:** `getSummary` + top 5 agents by deposit (`agentPerformance.service.ts`) + `lead_cost`.
- **Last 7 days:** rolling window, summary + by-source bookings (`sourceHierarchy.ts`) + lead cost + top agents.
- Agent performance unwinds `agent_allocations`; binder comes from the allocation and the full `deposit_amount` is credited to each split agent (known gap, kept for compatibility).
- **Lead cost** (`leadCost.service.ts`) sums stored CPL: Form Leads `duplicate: { $ne: true }`; Call Leads `billableCallLeadFilter()`. Null `cpl` increments `unresolved_count`. Catalog Source Granularities in scope are seeded, so zeros remain.

## Invariants

- Analytics is read-only.
- Booking cancellation = `BookedLead.cancelled` ref set (`is_cancelled`), not merely a cancelled-leads row.
- `derived_source_company` prefers the employee snapshot over joined lead slugs.
- The summary response keeps the `{ report, generated_at, data }` wrapper; the daily Owner report depends on it.

## Related modules

- Models: `admin/adminScope.service.ts` (`getAdminModels()`)
- Live Insights (MCP, daily Owner report, Desk lead cost, Today spend): [`insights.md`](./insights.md)
- Agent allocations: [`agent-allocation.md`](./agent-allocation.md)
- CPL on leads: [`form-lead.md`](./form-lead.md), [`call-lead.md`](./call-lead.md)

`analytics.service.test.ts` covers Booking source attribution and the registry granularity match. `leadCost.service.test.ts` covers lead cost. `v1-admin-database-scope.routes.test.ts` covers rejection of retired database scopes on summary and overview.

## Website outcomes

The website-outcomes report reads the Main Site Form Lead cohort and official Booking/Cancellation references, with unknown attribution, eligible denominators, recorded-money completeness and maturity limits. It reuses analytics JSON/CSV and existing runtime models; the isolated preview uses its asserted test database. See [bounded report contract](../../website-attribution/README.md).
