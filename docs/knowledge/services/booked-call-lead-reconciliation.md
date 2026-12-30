---
type: Service
title: Booked Call Lead Reconciliation
description: Refresh Call Leads and bookings from Granot Booked Jobs CSV ingest. Extension and HTTP automation final-apply no longer call this path.
tags: [call-lead, booking, enrichment]
status: current
stale_after: 2027-03-31
resource: src/services/reconciliation/bookedCallLeadReconciliation.service.ts
applies_to:
  - src/services/reconciliation/bookedCallLeadReconciliation.service.ts
  - src/services/reconciliation/bookedCallLeadRows.ts
  - src/routes/v1.routes.ts
  - src/routes/extension-granot-apply.routes.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/reconciliation/bookedCallLeadReconciliation.service.ts
  - id: glossary
    resource: docs/operations/shared-glossary.md
    title: Platform glossary
generated:
  by: process:okf-docs-optimization
  at: 2026-08-22T02:54:00Z
---
**Platform glossary:** [glossary](../../operations/shared-glossary.md)  
**Primary code:** `src/services/reconciliation/bookedCallLeadReconciliation.service.ts`  
**Domain terms used:** [Call Lead Enrichment](../../operations/shared-glossary.md), [Booking Chain](../../operations/shared-glossary.md), [Sheet Sync](../../operations/shared-glossary.md), [Job Number](../../operations/shared-glossary.md), [Granot CRM](../../operations/shared-glossary.md), [System of Record](../../operations/shared-glossary.md)

# Booked Call Lead Reconciliation

**Role:** Preview how Granot **Booked Jobs** rows compare with existing **Call Leads** and **Bookings**. It writes nothing. Distinct from **Call Lead Enrichment** (Follow Up Estimates path).

**System of Record:** MongoDB `call_leads` and `booked_leads`. Granot CRM rows are an enrichment/reconciliation input, not authoritative for linkage. This service does **not** create Bookings; booking creation stays in [`bookings.md`](./bookings.md).

Import from `src/services/reconciliation/`.

## HTTP entry points

| Route | Function | Persists? |
|-------|----------|-----------|
| `POST /api/v1/call-leads/booked-reconciliation/preview` | `previewBookedCallLeadReconciliation` | No — dry-run per row |
| `POST /api/v1/call-leads/booked-reconciliation/sync` | Owner extension receipt apply (`extensionApply.ts`) | Captures a receipt and updates the Lead only (jbell, December 30, 2026). It opens no booking intake and writes no Booking. File the sale in Admin: [how a booking gets in](../lead-lifecycle/booking-intake.md) |

This service only previews. Extension `/sync` accepts only `operation_kind: booking_action_apply` (`extension-granot-apply.routes.ts`).

Batch schema: `bookedCallLeadReconciliationBatchSchema` (1–100 rows). Row shape mirrors Granot Booked Jobs columns (`job_no`, `source`, `customer`, `phone`, `email`, `from`/`to` city-state, `from_zip`, `to_zip`, `est_cf`, optional `section`, `prior`, `book_date`, `granot_crm_username`).

## Row parsing (`bookedCallLeadRows.ts`)

1. Clean placeholders (`na`, `n/a`, `-`, etc.) from string cells.
2. Parse Granot `from`/`to` city-state plus 5-digit zips; `local` via shared `deriveLocal` only when both states resolve.
3. Map `source` label → catalog assignment via `resolveLeadSourceAssignment` (skipped when `VANTAGE_TEST_RUNNER=true`) with `resolveSourceCompanyFromLabel` as fallback. Unknown labels warn and fail validation.
4. Normalize phone for matching (`normalizePhoneNumberForMatch`).
5. Optional `est_cf`; `book_date` as `MM/DD/YYYY` through `parseFloridaCalendarDate` (Eastern calendar date, not a UTC midnight guess); email validation.

### Row eligibility (`validateParsedRow`)

| Rule | Effect |
|------|--------|
| `job_no` required | `invalid` if missing |
| `source` required and must resolve | `invalid` if missing/unknown |
| `section === "bookedJobs"` **or** `prior === "5"` | Otherwise `invalid` |

## Resolution flow (per row)

```
parse + validate
      │
      ▼
BookedLead.findOne({ job_no })
      │
      ├─ found ──► lead_model must be CallLead; load call lead by lead_ref
      │            └─► booking_chain path (lead + booking + optional customer)
      │
      └─ missing ──► call-lead-only match (job_no → phone fallback)
                     └─► call_lead path (lead only)
```

### Path A — booking exists (`job_no_with_booking`)

1. Match `BookedLead` by raw `job_no`.
2. **Conflict** if `lead_model !== "CallLead"` or `lead_ref` call lead missing.
3. **Conflict** if matched call lead has an assigned source incompatible with the CRM row.
4. Diff fields → `updateable` / `unchanged`.

### Path B — no booking yet (`job_no_only` / `phone_only`)

Used when CRM has a booked job but Vantage has not created `booked_leads` yet.

1. **Job-no candidates:** eligible call leads with same `job_no`. Assigned-source miss here is **`conflict`**.
2. Else **phone candidates:** regex sieve + in-memory exact verify. Assigned-source miss here is **`no_match`**.
3. Eligible = **not** `created_on_unmatched`, **not** booked, **not** cancelled (max 25, newest by `timestamp` then `createdAt`).
4. Source compatibility: unassigned (`null` / `not_provided`), or same `lead_source_company`, or same `source_granularity_key`, or same `source_company`. Tie-break by recency; warn on multiple matches or claiming an unassigned source.
5. **Job-no conflict on phone match:** if the lead already has a different `job_no`, warn and **skip updating `job_no`** (other lead fields still update).
6. Prefer phone/source candidates whose `job_no` is empty or matches the CRM row.

## Match methods

| `match_method` | Meaning |
|----------------|---------|
| `job_no_with_booking` | `BookedLead` found by `job_no` + linked `CallLead` |
| `job_no_only` | No booking; call lead matched by `job_no` |
| `phone_only` | No booking; call lead matched by phone (and source rules) |
| `none` | No match |

## Result statuses

| Status | Meaning |
|--------|---------|
| `updateable` | N fields differ |
| `unchanged` | All fields match |
| `invalid` | The row failed parsing or validation |
| `conflict` | Wrong Booking type, missing Lead, or a different assigned source on the Booking or job-number path |
| `no_match` | No Booking and no eligible Call Lead, or a source miss on the phone path |

## Fields compared

**Call lead:** `job_no` (unless phone-path job conflict), `name`, `email`, cities/zips/states, `cubic_feet`, source assignment or `source_company`, `local` (preserved with warning if states unresolved). `phone_number` is never compared.

**Booking (path A only):** `source` (display label), `local`, `book_date`.

**Customer (path A only):** reported when the row has a customer name and phone and the Booking is not linked to that Customer. Change keys: `booking.customer`, `customer.create_or_link`.

Lead change keys use `lead.*`. Booking keys use `booking.*`.

## Source company rules

- **Compatible:** unassigned, or same `lead_source_company`, or same `source_granularity_key`, or same `source_company`.
- **Unassigned claim:** the preview warns (`Claiming unassigned call lead source as …`).
- **Assigned mismatch on booking path or job-no-only path:** `conflict`.
- **Assigned mismatch on phone path:** `no_match`.

## Invariants

- Never creates `BookedLead` or changes `lead_ref` / `lead_model`.
- Never updates call leads that are `booked`, `cancelled`, or `created_on_unmatched` on the no-booking path (booking from-source unmatched creates are out of scope).
- Phone matching always re-verifies normalized digits after the Mongo regex sieve.
- Do not bypass `parseBookedCallLeadRow`, source-label resolution, or `deriveLocal`.

## Tests

`bookedCallLeadReconciliation.service.test.ts` — phone/source matching, cross-source rejection, job_no conflict warnings, preference for non-conflicting job_no on phone match.

## Related modules

| Module | Relationship |
|--------|----------------|
| `bookedCallLeadRows.ts` | Row parse/validate/clean |
| `enrichment/callLeadEnrichment.service.ts` | Follow-Up Estimates call rows |
| `bookings/` | Booking creation and mirror |
| [`call-lead.md`](./call-lead.md) | Call lead create/update semantics |
