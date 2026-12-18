---
type: Service
title: Insights
description: Insights › Analytics (period vs comparison, rankings with rank change, five tabs), Reviews, the Outreach Desk's lead cost per rep, the live Daily Operations lead spend and Today’s Finance tab. Every lead is priced live from the Operations Registry lead-cost schedule.
tags: [analytics, insights, cpl, owner-dashboard]
status: draft
stale_after: 2027-01-06
resource: src/services/insights/
applies_to:
  - src/services/insights/**
  - src/routes/insights-admin.routes.ts
  - vantage-admin/lib/api/insights.ts
  - vantage-admin/components/insights/**
  - vantage-admin/components/daily/lead-spend-panel.tsx
  - vantage-admin/components/outreach-desk/views/lead-cost-card.tsx
owners: [team:main-server, team:vantage-admin]
sources:
  - id: primary
    resource: src/services/insights/
  - id: design
    resource: ../dashboard-redesign-proposal/09-analytics-redesign.md
    title: Analytics redesign (workspace root)
  - id: glossary
    resource: ../CONTEXT.md
    title: Platform glossary
generated:
  by: agent:claude-code
  at: 2026-10-06T23:00:00Z
---
**Platform glossary** · [Shared glossary snapshot](../../operations/shared-glossary.md)
**Design:** workspace `dashboard-redesign-proposal/09-analytics-redesign.md` (Owner request 2026-10-06: live lead cost,
comparisons first, live daily spend, lead cost per rep on the Desk).
**Domain terms used:** [CPL](../../operations/shared-glossary.md), [Source Company](../../operations/shared-glossary.md), [Source Granularity](../../operations/shared-glossary.md), [Agent Allocation](../../operations/shared-glossary.md), [Receiver Agent](../../operations/shared-glossary.md)

# Insights

Read-only. Replaces the admin's use of the `analytics/*` reports for the Insights › Analytics page; those reports and
their CSV export stay for compatibility ([`analytics.md`](./analytics.md)).

## Lead cost is read live

`pricing.ts`: a lead costs the CPL its feed (Source Granularity) has in the Operations Registry schedule
(`cpl_rate_periods`, non-archived) for the lead's **New York business day**, read on every request. Changing a feed's
lead cost in Setup therefore changes Analytics, Today and the Desk on the next read, without waiting for a CPL correction
job. The stamped `Lead.cpl` is not read here (it still feeds the Sheets and the correction job).

Same rule as `resolveCplFromPeriods`: duplicates cost $0 (`duplicate`), a lead with no feed has no cost (`no_feed`), a
feed with no single period covering the day is `unpriced` (counted, $0, surfaced as a data-quality number, never hidden).
Call Leads with `created_on_unmatched` are not leads (the Daily Operations rule).

The Lead cost sheet in Setup offers "All leads, past and future" (effective date = the schedule's first day), which
re-prices history; a dated change re-prices from that day.

## Time

`period.ts`. A period is a half-open run of New York business dates `[start, end_exclusive)`. Presets: today,
yesterday, this/last week (Monday weeks), this/last month, last 30/90 days (include today), quarter/year to date,
custom (≤ 2 years). Comparison: `previous` (to-date presets compare the same elapsed span of the previous unit; full
spans compare the span immediately before) or `last_year`; `coverage` is `none`/`partial` before the first recorded lead
(2026-04-30). Buckets are days up to 31 days, Monday weeks above.

Stored conventions: a lead's day is its real arrival day through `leadInstant` (wall clock for every ingestion path
except Granot-created leads), exactly as Daily Operations counts it; `book_date`, `cancel_date` and `review_date` are
date-only values matched as `[D 00:00Z, D+1 00:00Z)`. This fixes the old reports' `$lte to` that cut off the last day.

## Facts and bases

`facts.ts` loads lean rows per period (≈2k leads, ≈230 bookings a month; ~1.2 s for two 30- or 90-day periods on
production, measured 2026-10-06) and everything else is in-memory and unit-tested:

- **Activity** (Overview, Team, Bookings): bookings whose book date is in the period ÷ leads that arrived in it.
- **Cohort** (Sources, receivers, the Desk): of the leads that arrived in the period, those booked as of now
  (`Lead.booked` → `booked_leads`). `cohort_maturing` while the period is younger than the median time to book.
- Booking source: `employee_source_snapshot` first, then the lead's feed; referral bookings → `referral`, leadless or
  lead-less bookings → `no_lead`, else `unknown`.
- **Split credit**: each allocation credits its own `binder_amount` and the same share of the deposit
  (`binder share`, or 1/n when the booking binder is 0); the booking counts once per agent. Agent deposits sum to the
  bookings' deposits (the legacy `agent-performance` report credits the full deposit to each agent).

## Comparison rules (`metrics.ts`)

Counts and money carry `delta` and `delta_pct`; rates carry points (`delta`, `delta_pct` null). `tone` follows what is
good for the business (`better`: up / down / none). Below `INSIGHTS_MIN_BASE` (20) on either side `small_base` is set and
`delta_pct` withheld. Rankings carry `rank` and `rank_change` (null + `is_new` when absent before).

## HTTP (`insights-admin.routes.ts`, behind `requireApiSecret`, `{ ok, data }`, `Cache-Control: no-store`)

| Route | Returns | Access |
|---|---|---|
| `GET /api/v1/admin/insights/analytics?period&compare&from&to&sources` | `InsightsAnalyticsReport`: scorecards, current + comparison series, movers (sentences), data quality, sources (companies with feeds, local/LD, pickup states, lanes), team (sales agents, receivers), bookings (merchants, mix, time to book, cancellations), definitions | Owner, Admin |
| `GET /api/v1/admin/insights/reviews?period&compare&from&to` | `InsightsReviewsReport` (published testimonials: averages, star histogram, monthly, newest three, `last_ingested_at`, `stale` after 14 days) | Owner, Admin |
| `GET /api/v1/admin/insights/allocation-cost?period&compare` | `InsightsAllocationReport`: per receiver agent (the Desk's assignment) leads, allocated spend, share, by source company and feed, booked, cost per booked; every active rep and an Unassigned row | Owner (signed actor) |
| `GET /api/v1/admin/daily-operations/lead-spend` | `InsightsLeadSpendDay`: spend today / yesterday / day before (and by this hour), hourly, by company with rate labels | Owner (signed actor) |
| `GET /api/v1/admin/money/spend?range=today\|yesterday\|this_week\|this_month` | Today › Finance uses the Money read. `rep_cost` remains null with `compensation_missing` until rep pay is recorded | Owner (signed actor) |

`sources` is a comma list of Source Company slugs; it narrows leads, bookings and cancellations together.

### Desk cost access

[`insights-admin.routes.ts`](../../../src/routes/insights-admin.routes.ts) registers `/api/v1/admin/insights/allocation-cost` with `read(handler, true)`. Its `requireOwner` invokes `requireRegistryOwnerActor`. [Role tests](../../../src/routes/insights-admin.routes.test.ts) distinguish this Owner-only allocation from general analytics. A Manager may read [weekly Desk performance](../../operations/implementation-map.md#role-identity-and-command-boundaries) but cannot request allocation cost or full Desk configuration. Rep binder is a separate `rep-metrics` read. Owner Pulse spend comes from [Today summary](daily-operations.md#owner-today-summary-today-t1-december-2026).

## Invariants

- Read-only; no models are compiled for writes (raw collection reads through `insightsCollection`).
- One pricing rule for every surface (`priceLead`); do not sum stamped `cpl` in new reads.
- Add a metric in `analyticsReport.ts` with its definition in `INSIGHTS_DEFINITIONS` and mirror the type in the admin.

## Tests

`src/services/insights/insights.test.ts` (period engine, live pricing incl. re-pricing on a cost change, comparison
rules, split credit, rank change, cohort vs activity, sources filter, time to book, movers, allocation, live daily
spend, money, reviews); `src/routes/insights-admin.routes.test.ts` (Owner gates, validation, envelope).
CPL save regression (the "multiple documents unless `ordered: true`" error): `ops/insights/cpl-schedule.replica.ts`
on the local `csi01` replica (`node --import tsx ops/insights/cpl-schedule.replica.ts`).
Browser walk against the real server (2026-10-06): `node --import tsx ops/insights/seed-synthetic.ts
--database=testvantagemovers_insights` (≈150 days of synthetic leads, bookings, cancellations, lead costs, reviews on
the loopback replica), then `ops/local-integration/serve.ts` and the Admin per `ops/local-integration/README.md`.


## Call reporting disposition

The November 3 shared Call policy uses `hasReportingEligibleCall` / `reportingEligibleCallLeadFilter` (`leads/callLeadAdmission.ts`): saved RingCentral qualification, the closed 69-ID native Best Relocation historical manifest, or protected final source admission with matching canonical company/feed IDs. It excludes Calls missing that admission and unmatched Calls, prices Form Fill and effective duplicate/bad Calls at zero, and retains reporting-eligible exception volume separately. Facts project `external_call_admission`, RingCentral final evidence, `form_fill`, and trusted imported review facts before pricing. Analytics, allocation, daily spend, Money and the Desk use billable volume for counts/costs and expose separate `bad_calls` counters (`bad_calls_today` on the daily view). Live feed rates and canonical `duplicate` meanings remain intact. Official Booking/Cancellation totals are independent of call billability. See [release record](../../lead-reporting-retirement/README.md) for deployment and backfill qualification.

The final Best Relocation source-admission implementation is separate from production application: the entire source apply is owner-held, including the 125 proposed new normal Calls, and no production final-import admissions have been applied. The Source Company remains active. The independent general November 1 Call backfill and ingestion-policy shutdown do not claim source-ingestion completion.

The historical manifest restores reporting eligibility for already saved scoped Calls while final ingestion is held. It uses exact IDs rather than a Source Company bypass, applies existing quality/billing flags, and writes no admission/checker facts, revisions or source receipts. Full native evidence stays private; the runtime exports its version, capture time and ID hash.


**November 4 Call parity review:** [canonical billing policy](../../call-lead-billing.md#form-fill-convergence-and-final-evidence-ordering) owns company-scoped Form Fill, bounded transactional follow-up and final-result ordering. Reporting exclusions remain separate from Booking/Cancellation reporting and Desk eligibility. [Evidence and release limits](../../call-billing-review-2026-11-04.md).
