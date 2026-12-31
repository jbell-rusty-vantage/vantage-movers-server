---
type: Service
title: "Bookings (`bookings/`)"
description: Create, update, and delete Booked Leads, including from-source, referral, leadless, the Owner backfill, job digits, the one Source spelling, and booking-chain sync.
tags: [booking, booking-intake, booking-source, job-digits, owner-backfill, sheet-sync]
status: draft
stale_after: 2027-02-28
resource: src/services/bookings/bookedLead.service.ts
applies_to:
  - src/services/bookings/bookedLead.service.ts
  - src/services/bookings/bookedLeadFromSource.service.ts
  - src/services/bookings/bookingSourceResolver.ts
  - src/services/bookings/ownerBookingAttach.ts
  - src/services/bookings/bookingMirror.service.ts
  - src/services/bookings/referralBooking.service.ts
  - src/services/bookings/leadlessBooking.service.ts
  - src/services/bookings/ownerBackfillBooking.service.ts
  - src/services/bookings/newBookingGuard.ts
  - src/services/bookings/bookingIdentity.ts
  - src/middleware/requireOwnerBookingFields.ts
  - src/services/bookings/bestRelocationImportGuard.ts
  - src/services/bookings/bookingJobNumber.ts
  - src/services/bookings/bookingJobNumberGuard.ts
  - src/services/bookings/bookingJobNormalizationInvariant.ts
  - src/routes/booking-reconciliation-cron.routes.ts
  - src/models/BookedLead.ts
  - src/services/granotLifecycle/bookingConfirmation.ts
  - src/services/granotLifecycle/confirmAttachment.ts
  - src/services/granotLifecycle/bookingOwnerCommands.ts
  - src/services/granotLifecycle/connectBookingToLead.ts
  - src/services/granotLifecycle/connectLead.ts
  - src/routes/v1.routes.ts
  - src/routes/granot-lifecycle-admin.routes.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/bookings/bookedLead.service.ts
  - id: glossary
    resource: docs/operations/shared-glossary.md
    title: Platform glossary
generated:
  by: process:docs-keeper
  at: 2026-09-08T20:30:00Z
---
**Platform glossary:** [glossary](../../operations/shared-glossary.md)  
**Primary code:** `src/services/bookings/`  
**Domain terms used:** [Booking](../../operations/shared-glossary.md), [Precise Booking Form](../../operations/shared-glossary.md), [Exact Job Booking Attach](../../operations/shared-glossary.md), [Employee Booking Submission](../../operations/shared-glossary.md), [Leadless Booking](../../operations/shared-glossary.md), [Booking Lead Reconciliation Case](../../operations/shared-glossary.md), [Connect Booking to Lead](../../operations/shared-glossary.md), [Referral Booking](../../operations/shared-glossary.md), [Unmatched Call Lead](../../operations/shared-glossary.md), [Booking Chain](../../operations/shared-glossary.md), [Sheet Sync](../../operations/shared-glossary.md)

# Bookings (`bookings/`)

**New here?** Start with the [booking intake overview](../lead-lifecycle/booking-intake.md): every way in, what is waiting on whom, and decisions D1 to D8.

**System of Record:** MongoDB `booked_leads`. Lead-attached Bookings mirror state onto Form Leads / Call Leads (`booked`, threshold flags, optional source assignment, recomputed CPL). Owner reporting via **Sheet Sync** (**Master Booked** + source lead rows).

Public mutating routes go through canonical adapters (`handleCanonicalCreate` / `Update` / `Delete`) and the executor ([`domain-commands.md`](./domain-commands.md)). The service functions below are the write primitives those adapters call.

**Six services — one lifecycle:**

| File | Role |
|------|------|
| `bookedLead.service.ts` | Core CRUD: create, update, delete, populate |
| `bookedLeadFromSource.service.ts` | Form/phone submission bridge → `createBookedLead` |
| `bookingMirror.service.ts` | Lead ↔ booking state sync + lead-update refresh + employee claim |
| `referralBooking.service.ts` | Referral bookings (no source lead) |
| `leadlessBooking.service.ts` | [Leadless Booking](../../operations/shared-glossary.md) create; Owner [Precise Booking Form](../../operations/shared-glossary.md) pending and Best Relocation import each open a [Booking Lead Reconciliation Case](../../operations/shared-glossary.md) |
| `ownerBackfillBooking.service.ts` | One past sale from the Owner's workbook (no route; only the backfill tool calls it) |

Helpers: `newBookingGuard.ts`, `bookingSourceResolver.ts`, `ownerBookingAttach.ts`, `bookingWarnings.ts`, `bookingIdentity.ts`, `bestRelocationImportGuard.ts`. Agent resolution: [`agent-allocation.md`](./agent-allocation.md).

## HTTP entry points

| Route | Service / command |
|-------|-------------------|
| `POST /api/v1/booked-leads` | `createBookingFromLead` → `createBookedLeadInTransaction` |
| `POST /api/v1/booked-leads/from-source` | `createBookingFromLead` → `createBookedLeadFromSourceInTransaction` |
| `PATCH /api/v1/booked-leads/:id` | `updateBookedLeadInTransaction`. Two fields are [Owner-only](#update-updatebookedlead) |
| `DELETE /api/v1/booked-leads/:id?cascade=` | `deleteBookedLead` |
| `GET /api/v1/booked-leads` | `findAllBookedLeads` (last 200) |
| `POST /api/v1/referral-bookings` | `createExistingReferralBooking` → `createReferralBookingInTransaction` |
| `POST /api/v1/leadless-bookings` | `createLeadlessBooking` → `createLeadlessBookingInTransaction` |
| `GET /api/v1/admin/bookings/:bookingId/connect-lead-candidates` | Owner-only `listConnectLeadCandidates` |
| `POST /api/v1/admin/bookings/:bookingId/connect-lead` | Owner-only `connectBookingToLead` |

Public [Employee Booking Submission](../../operations/shared-glossary.md) is a separate HTTP path ([`employee-bookings.md`](./employee-bookings.md)) that may book-and-link via `claimAvailableLeadForBooking` or create a [Leadless Booking](../../operations/shared-glossary.md) + [Booking Lead Reconciliation Case](../../operations/shared-glossary.md). Gated Granot Owner Confirm may also mint an official [Leadless Booking](../../operations/shared-glossary.md) — see **5. Granot Owner Confirm / Update** below. Confirm is not `POST /api/v1/leadless-bookings` and does not open a case.

## Create paths

```
From-source attach plan    Direct API                 Referral / leadless
(resolveFromSourceAttach)  (booked-leads)
      │                          │                          │
      ▼                          ▼                          ▼
linked or Owner pending    input.lead_ref/model      no source lead
      │                          │                          │
      └──────── createBookedLead ─┘         createReferralBooking
                    │                       createLeadlessBooking
            mirrorBookingToLead                 (no lead mirror)
                    │
            Booking Chain Sheet Sync        booked_lead Sheet Sync
```

### 1. From source (`createBookedLeadFromSourceInTransaction`)

`resolveFromSourceAttach` (`bookedLeadFromSource.service.ts`) picks the attach plan.

**Owner [Precise Booking Form](../../operations/shared-glossary.md)** (not Best Relocation import):

- **Form Lead + Mongo ID:** Owner-selected attach via `resolveBookingSourceLead`. Linked, no case, `booking_origin=owner_booking`.
- **Call Lead:** [Exact Job Booking Attach](../../operations/shared-glossary.md) (`evaluateOwnerCallLeadMatch` → `queryEmployeeBookingCandidates` / `evaluateEmployeeBookingMatch`). No `findBestCallLeadMatchByPhone`. No [Unmatched Call Lead](../../operations/shared-glossary.md) mint. Zod requires `call_job_no`; phone is optional. Unique job → linked, no case, `booking_origin=owner_booking`. Miss or ambiguous → [Leadless Booking](../../operations/shared-glossary.md) + pending [Booking Lead Reconciliation Case](../../operations/shared-glossary.md) `origin=owner_booking`, `booking_origin=owner_booking`, HTTP 201, `data.reconciliation_case_id`.

**Best Relocation import** (`ingestion_source=best_relocation_sheet`) still uses `resolveBookingSourceLead` for Call Lead: job lookup (**409** if more than one; newest-first, limit 5), else `findBestCallLeadMatchByPhone`, else **409** ("No existing Call Lead matched"). It no longer mints an Unmatched Call Lead. Phone-or-job identity at Zod.

`resolveBookingSourceLead` remains for Form Lead requests and that import Call Lead path only.

Then:

1. Optional `source_company` override runs `resolveLeadSourceAssignment` (channel from lead model). That assignment + a new CPL snapshot is written onto the lead **before** booking. Missing CPL after that write emits `lead.cpl.missing_rate` on the public path (canonical path emits it in `finalize`).
2. Display `source` on the booking is the lead/assignment snapshot label when present, else the company slug.
3. **`deriveBookedLeadAgentAllocations`** from `agent`, optional `split_agent`, `binder_amount`.
4. Linked plans delegate to **`createBookedLead`** with `lead_ref`, optional `customer_name`/`customer_phone`, `submission_id`, and `booking_origin=owner_booking` on the Owner path. Pending Owner Call Lead plans go through `createLeadlessBookingInTransaction` (sheet `owner_booking.create_pending`).
5. Direct `createBookedLead` may omit `job_no` so a Call Lead can be booked before a Job Number exists. Public `/booked-leads` Zod still requires `job_no`. Only a Best Relocation CallLead import reaches this without a Job Number (retired). In Job Number `enforce` mode that write is refused (`missing`).

**Best Relocation import** also: `requireBestRelocationImportSource` requires `best_relocation_leads`. When true, create may resolve **inactive** catalog agents (`allow_inactive_agents`) and, if the lead has no receiver yet, stamp primary-agent receiver attribution (`receiver_agent_source: best_relocation_sheet`, value `Booked Deals:<job_no>`).

### 2. Direct (`createBookedLead`)

Pre-transaction (outside Mongo txn):

- `resolveAgentAllocations` (optional `includeInactive`), `resolveActiveMerchantName`, `resolveTotalBinderAmount`, `buildBookedLeadWarnings`.

Inside `runSheetSyncWrite` / `persistBookedLeadCreateInTransaction`:

1. Load linked lead. Best Relocation import also guards `lead.source_company`.
2. **`source` on the booking** via `resolveBookedLeadSource`: Form Lead company correction (`getFormLeadSourceCompanyForBooking`) → lead snapshot labels (`crm_source_label_snapshot` / granularity / company) → resolved lead company label → input `source`.
3. **`local`:** request or lead; **required for FormLead**, optional for CallLead.
4. **Customer:** `upsertCustomerFromBookingContact` when name override; else `upsertCustomerFromLead`.
5. **One booking per lead:** `findOne({ lead_ref, lead_model })`.
   - **Same `submission_id`:** return existing booking, event `booking.duplicate_submission_ignored`, **no sheet job**.
   - **Existing, different submission:** **upsert** booking fields + `mirrorBookingToLead` → `booking_chain` / `booked_lead.upsert`.
   - **No existing:** insert + mirror → `booking_chain` / `booked_lead.create`.
6. **`mirrorBookingToLead`:** sets `lead.booked`, threshold flags, optional source assignment + CPL snapshot, optional `local`.

Post-commit: `finalizeSheetSync`; events `booking.created` or `booking.upserted`.

### 3. Referral (`createReferralBooking`) — **Referral Booking**

- **No** `lead_ref` / `lead_model`; `is_referral_booking: true`, `source: "referral"`.
- **409** if `job_no` already exists (raw `job_no` lookup, not only the normalized unique index).
- Customer from contact fields only; **no** `mirrorBookingToLead`.
- Sheet job: `resource: "booked_lead"`, `operation: "referral_booking.create"` (not `booking_chain`).
- Stamps `source_granularity { label: "Referral", basis: "referral" }`.
- Public **update, cancel and delete are allowed** since December 21, 2026 (#292). An update can't change its source ([`cancelled-lead.md`](./cancelled-lead.md)).
- No [Booking Lead Reconciliation Case](../../operations/shared-glossary.md). No `booking_origin`.
- Separately, the gated Granot lifecycle Owner command in `granotLifecycle/referralBooking.ts` creates the same canonical no-Lead shape from an accepted immutable Referral Observation plus explicit official fields. The flag defaults to false in code and is on in production (cases have been filed through it since September 2026).

### Always save (`lead_type: "Auto"`)

`POST /api/v1/booked-leads/from-source` with `lead_type: "Auto"` is the Owner's booking form (Owner, 2026-12-28: a booking goes through no matter a lead match, and he can connect it later). Code: `bookings/autoBooking.service.ts`; finding the lead: `bookings/bookingLeadLookup.ts`.

- **Required:** `book_date`, `job_no`, `customer_name`, `agent`, `binder_amount`, `deposit_amount`, `merchant`. **Optional:** `split_agent`, `customer_phone`, `source_granularity_label`, `lead_id` (a LID or a Mongo ID), `local`, `submission_id`.
- **Refuses only** a missing field, an unknown agent or merchant, and a job number that already has a booking (409 `job_number_taken` with `existing_booking_id`; `P5569587` and `5569587` are one job).
- **It never creates a lead**, never links on a phone number, and only marks a lead booked (`booked`, `over_*`): its source, CPL and `local` stay as they are.

| Situation | Result |
|---|---|
| `lead_id` finds one available lead | Linked, whatever its job number or source. A different job number is recorded in `job_no_override_reason` without asking |
| No `lead_id`, one available lead with the job number | Linked. Unavailable leads beside it don't block it; one Form Lead wins over Call Leads on the job |
| Several available, none, or the lead is booked, cancelled, a duplicate, bad or not qualified | Saved with no lead, `lead_result.reason`, a pending lead case, and up to three available leads as `suggestions` |
| The lookup fails | Saved with no lead, `matching_unavailable` |
| Afterwards | The rematch cron may still link by job number for `no_lead_found` and `matching_unavailable`, but never after a typed `lead_id` |
| Source typed and different from the lead's | Linked. The booking keeps the typed source (`source_granularity`, basis `booking_input`); the lead keeps its own |
| Source label unknown | Saved without it, with a warning |
| Binder larger than the deposit | Saved, with a warning |

The response adds `lead_result { linked, reason, lead, suggestions, differences }`. The lookup runs outside the transaction, so a failed read can't abort the booking; the chosen lead is read again inside it. The case's first match attempt keeps the exact reason, so a retry of the same submission answers the same. On a booking from To finish, `suggestions` leave out leads that would need an override reason. The other two `lead_type`s keep their contracts.

### 4. Leadless (`createLeadlessBooking`)

- `POST /api/v1/leadless-bookings`. Sets `is_leadless_booking`. **409** if `job_no` already exists.
- **Source, one of three.** (1) `source_granularity_label`, one of our `crm_label`s ("10best Inbounds"): stores the company slug in `source` plus `source_granularity` with basis `booking_input`; send it alone. (2) `source_company` with an optional `source` label, resolved by `resolveLeadSourceAssignment`; channel is `call` when the label matches `/inbound|call/i`, else `form`; stored `source` is the request label or the assignment snapshot. (3) None: `source: "not_provided"`. A blank source is never resolved to Main Site (`bookings/bookingSource.ts:statedBookingSource`), and Master Booked prints "not provided".
- **Owner (non-import), including explicit [Precise Booking Form](../../operations/shared-glossary.md) Leadless:** always opens a pending [Booking Lead Reconciliation Case](../../operations/shared-glossary.md) `origin=owner_booking`, `reason=no_match`, sets `booking_origin=owner_booking`, HTTP 201, `reconciliation_case_id`. Sheet job: `resource: "booked_lead"`, `operation: "owner_booking.create_pending"`.
- **Best Relocation import** (`ingestion_source=best_relocation_sheet`): case `origin=external_sheet_ingestion`, `status=pending`, `reason=no_match`. Sheet stays `leadless_booking.create`. No `booking_origin`. Unchanged.
- Employee public submit opens its own cases ([`employee-bookings.md`](./employee-bookings.md)).
- Best Relocation import may resolve inactive agents.
- Public **update, cancel and delete are allowed** since December 21, 2026 (#292). A cancel also dismisses the pending case.
- `connectBookingToLead` can link this booking to a Lead later, and resolves its pending case. The [Owner case actions](./employee-bookings.md#owner-case-actions) can too.

### 5. Granot Owner Confirm / Update — official Leadless

Gated Owner commands in `granotLifecycle/` (`bookingConfirmation.ts`, `confirmAttachment.ts`, `bookingOwnerCommands.ts`). Distinct from `POST /api/v1/leadless-bookings` and from employee submit.

- **Confirm** may attach a Lead or write official `is_leadless_booking: true` (no `lead_ref` / `lead_model`, customer from Observation contact, booking-only Record Link). Attachment resolution is server-owned. Lost attached-path claim fails closed; it does not fall through to Leadless. Confirm does **not** open a [Booking Lead Reconciliation Case](../../operations/shared-glossary.md). Missing `booking_origin` is still official Granot Leadless. See [`booking-reconciliation.md`](../granot-lifecycle/booking-reconciliation.md).
- **Update Existing Booking** (`updateExistingBooking`) allows a Granot official Leadless Booking: `isGranotOfficialLeadlessBooking` — leadless, not referral, not `booking_origin=employee_booking` or `owner_booking`, no `lead_ref` / `lead_model`. Official fields only; Master Booked sheet. Employee and Precise Form pending rows stay rejected here.
- **Connect Booking to Lead** (`connectBookingToLead`) is an Owner-only command on a connectable Leadless Booking: `isConnectableLeadlessBooking` = leadless, not referral, not cancelled, no `lead_ref` / `lead_model`, **any** `booking_origin`. It is wider than `isGranotOfficialLeadlessBooking`, which rep metrics and Update Existing Booking keep. A pending [Booking Lead Reconciliation Case](../../operations/shared-glossary.md) does not block it: the same transaction sets the case `resolved` with an `attach_existing` history entry and clears its rematch retry. A Lead outside the booking's source needs an override reason unless the booking came from Vantage's own forms (`owner_booking`, `employee_booking`); a booking whose `source` is a label is compared with the Lead's slug and its label snapshots. The Owner picks an eligible unbooked Form or Call Lead from `/bookings` or `/manual` (not `/bookings/reconciliation`). The command claims the Lead, sets `lead_ref` / `lead_model` / `is_leadless_booking: false`, mirrors booked onto the Lead without rewriting official Binder / Agents / Deposit / Merchant / book date or CPL, writes EntityChange for Booking and Lead (and an existing Record Link if one is already there — it does not mint a new link), and queues one coalescible `booking_chain` / `booked_lead.connect_lead`. A booking whose source is `not_provided` takes the Lead's source label; a stated source is kept. Exact same Lead is `already_satisfied`. A different Lead or an already-booked Lead is `IDENTITY_CONFLICT`. Stale booking revision is `DOMAIN_REVISION_CONFLICT`. Flag-off is `422 POLICY_BLOCKED`. Candidate search is `GET /api/v1/admin/bookings/:bookingId/connect-lead-candidates`; empty `q` returns an empty page plus up to three `suggestions`. See [`owner-booking-intake.md`](https://github.com/jbell-rusty-vantage/vantage-movers-server/blob/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs/knowledge/granot-lifecycle/owner-booking-intake.md).

### 6. Owner backfill (`backfillOwnerBooking`)

`createOwnerBackfillBookingInTransaction`, reached only through `runOwnerBackfillBooking` from `pnpm ops:owner-bookings-backfill` (plan, then one approved batch at a time, then rollback if needed). One past sale from the [Owner's workbook](../lead-lifecycle/owner-booking-workbook.md) becomes a no-lead or Referral booking.

- Needs an Owner or Admin actor. Refuses when any booking holds the job's digits.
- Accepts former agents and merchants without reactivating them.
- Keeps the Owner's timestamp and book date. Writes `booking_origin: "owner_backfill"`, `provenance` (sheet, rows, plan checksum, batch) and `source_granularity` with basis `owner_sheet`.
- Opens no case and writes no Today fact. Links no Lead; Connect Booking to Lead accepts it later.
- A refunded sale gets a second command, `createCancellation` with `kind: "refund"`.

## Update (`updateBookedLead`)

- `PATCH /api/v1/booked-leads/:id` runs `updateBookedLeadInTransaction`, which edits **lead-backed, leadless and Referral** bookings. Without a Lead there is no mirror and the Sheet job is `booked_lead` / `booked_lead.update`. **409** when a lead-backed booking lost its `lead_ref`/`lead_model`, or when a Referral's source would change. **404** if missing.
- **Owner only** (`requireOwnerBookingFields`): `allow_former_agents: true` with `agent_allocations` credits an inactive agent for this change. `source_granularity_label` sets the booking's source by one of our `crm_label`s (exactly one match, else 422), basis `owner_override`; send it or `source`, not both. The plain `source` field does not change `source_granularity`.
- The older `updateBookedLead` function (not the route) still refuses leadless and Referral bookings.
- Merchant re-resolved when provided; deposit drives `over_2000` / `over_4000`.
- Agent changes: `resolveAgentAllocations` + `patch` (default) or `replace` — see [`agent-allocation.md`](./agent-allocation.md). Warnings are built from the **incoming** resolved list, not the merged list.
- `local` = `input.local ?? booking.local ?? lead.local`.
- Canonical `updateBookedLeadInTransaction`: if no `BOOKED_LEAD_CHANGE_PATHS` diffs, **noop** — no save, no mirror, no Sheet job.
- The older `updateBookedLead` always saves + mirrors + `booking_chain` / `booked_lead.update` (no field-diff short-circuit).
- Mirror on update does **not** pass a source-company override.

## Delete (`deleteBookedLead`)

**404** if missing. **409** if the booking has neither a linked lead nor `is_referral_booking` / `is_leadless_booking`. If `booking.cancelled` is set, needs `cascade=true`.

Referral and leadless **delete** are supported (they skip `clearBookingFromLead` when there is no lead).

**Queued mode:**

1. Optionally tombstone + delete linked `CancelledLead`.
2. `clearBookingFromLead` when a lead exists (`syncAfterClear: false`).
3. `source_lead` job `delete_booked_lead` when a lead exists.
4. Tombstone `delete_booked_lead` for the booking itself, then Mongo delete.

**Legacy mode:** cascade-delete cancellation sheets, `clearBookingFromLead` (inline sync), `deleteBookedLeadFromSheets`, Mongo delete.

Booking delete does not delete the Lead. Inside the same delete, before the Booking document is removed, it releases live Granot claims:

- An active [Granot Record Link](../../operations/shared-glossary.md) whose `booking_ref` is this Booking: `$unset` `booking_ref` and advance `domain_revision` by 1. The link stays `active`. `lead_ref`, `source_scope`, and `last_observation_id` stay. A superseded link is left alone. The write is `collection.updateOne` compare-and-swap; a lost match aborts the delete. One `GranotRecordLink` EntityChange records the cleared `booking_ref`.
- An open [Granot Booking Reconciliation Case](../../operations/shared-glossary.md) whose `deterministic_booking_id` is this Booking: `$unset` that id and advance `case_revision` by 1. The case stays `open`. Resolved cases keep `deterministic_booking_id` and `resolution.entity_ref`.

Referral and leadless deletes skip `clearBookingFromLead` and still release a matching active `booking_ref`.

Cancellation delete does not clear Record Link `booking_ref`. The Booking is still there.

## Lead mirror (`bookingMirror.service.ts`)

### `mirrorBookingToLead`

Called on every lead-attached booking create/upsert/update. Writes `booked`, `over_2000`, `over_4000`; may write `local`; when `sourceCompany` is passed, runs `resolveLeadSourceAssignment` onto the lead; recomputes CPL unless `preserveExistingCpl=true` (reconciliation / employee claim paths).

### `refreshAttachedBookingFromLead`

Called from **form/call lead update** after lead save:

- No `lead.booked` → `source_lead` job only.
- Booking missing or `lead_ref`/`lead_model` mismatch → `source_lead.update.booking_*` warn, `source_lead` job only.
- Else upsert customer from the lead and copy `local` when the lead has a value. Save the booking only if customer or `local` changed. Always return `booking_chain` when the booking is valid.

### `clearBookingFromLead`

Booking delete: clears `booked`, `cancelled`, threshold flags. Legacy path also runs inline `syncSourceLead`; queued path relies on the enqueued `source_lead` job.

### `claimAvailableLeadForBooking`

Atomic `updateOne` used by employee submit. Filter: not booked, not cancelled, not duplicate; Call Leads also `created_on_unmatched != true`. Sets `booked` + thresholds + optional `local`. **Does not rewrite CPL.** Returns `false` when another writer already claimed the lead (test: concurrent claims, only one wins).

## Lead EntityChange emission (LP-03, 2026-09-22)

Sales Intelligence reads Lead state only through durable `EntityChange` rows. Every write in this Service that changes a Form Lead or Call Lead now leaves one Lead change in the same session:

- **Canonical adapters (already emitted):** `createBookingFromLead` (direct and from-source), `updateBookedLead`, `deleteBookedLead`, `createCancellation`, Granot Confirm / Connect / Owner Booking commands. `mirrorBookingToLead`, `clearBookingFromLead` and `claimAvailableLeadForBooking` themselves do **not** emit, because these commands already diff the Lead and persist its change; emitting in the helper would double-stamp `domain_revision`.
- **Compatibility writers (new):** `createBookedLead`, `updateBookedLead` and `deleteBookedLead` in `bookedLead.service.ts` (still reached by `DELETE /api/v1/customers/:id` cascade) emit through `LeadChangeRecorder` with the fixed `booking-lead-mirror` system actor. The legacy/disabled Sheet Sync delete branch has no transaction; its change is written right after the Lead clear.
- **`resolveBookingSourceLead` (new):** takes an optional `{ session }`. The job-match phone correction and the phone-match job/phone correction (`correctBookingSourceCallLead`) each emit with the fixed `booking-source-resolver` actor and stamp the returned document's `domain_revision`, so the booking command's later `booked` change uses the current CAS value. `createBookedLeadFromSourceInTransaction` passes the command session, so they commit with the booking.
- `refreshAttachedBookingFromLead` writes only the Booking (customer, `local`), not the Lead; no Lead change is due.

Helper: `src/services/domainCommands/leadChangeEmission.ts` (before/after diff over `FORM_LEAD_CHANGE_PATHS` / `CALL_LEAD_CHANGE_PATHS`, `persistEntityChangeMutations`, revision stamp). A semantic no-op emits nothing.

## Derived fields and invariants

| Field | Rule |
|-------|------|
| `agent_allocations` | ≥ 1; catalog resolve; see agent allocation |
| `total_binder_amount` | Sum of allocation binders (±0.001) |
| `over_2000` / `over_4000` | From `deposit_amount` (`>` 2000 / 4000) |
| `source` (booking) | Company slug on Granot, backfill and `owner_override` bookings; the Lead's or entered label on the others |
| `source_granularity` | The one Source spelling: our `crm_label` or "Referral", plus `basis`. [Who writes which basis](../lead-lifecycle/booking-intake.md#booking-source) |
| `booking_origin` | `employee_booking`, `owner_booking`, `owner_backfill`; unset on Granot Confirm, Referral and direct creates |
| `submission_id` | Idempotency for repeat form posts; employee path uses a separate unique index |
| `cancelled` | Set by cancellation flow (not this service) |
| `job_no_override_reason` | Book lead only: why the job number differs from the linked lead's (10–500 chars), written at create and kept in change history |
| `normalized_job_no` | Pre-save from `job_no`; unique partial index `booked_lead_normalized_job_no_unique` (accepted alias `normalized_job_no_1`) |
| `job_digits` | Digits of `job_no` (`bookingJobDigits`), set by the same hooks; unique partial index `booked_lead_job_digits_unique`, so `P5556759` and `5556759` can't both be booked. Unset for a blank, separated or annotated number |
| `job_aliases` | Other job numbers for the same sale. Read by Booking Compare and the backfill plan; nothing writes it yet |
| `job_no` | Must satisfy the Booking Job Number rule on create or change (see Job Number validation) |

**Lead linkage:** Non-referral, non-leadless bookings require `lead_ref` + `lead_model`. Schema enforces via pre-validate hook.

**Upsert vs duplicate:** Second create for the same lead **updates** the booking unless `submission_id` matches — then no-op with the existing doc returned.

**New booking only (`require_unbooked_lead: true`, from-source).** Admin's Book lead flow sends this flag with a fresh `submission_id` for each user intent, and reuses it on retries. Inside the transaction, `assertLeadBookableForNewBooking` (`services/bookings/newBookingGuard.ts`) refuses with **409** `NewBookingRefusedError` instead of upserting. The rule is also enforced where the upsert is decided: `persistBookedLeadCreateInTransaction` with `refuse_existing_booking` refuses an existing `lead_ref` booking even when the lead's `booked` mirror is missing. It refuses when:
- the lead's booking was cancelled (`lead_cancelled`, with `existing_booking_id`). This is checked first, because a cancelled lead keeps `booked`;
- the lead is already booked (`reason: lead_already_booked`, with `existing_booking_id`), unless the booking carries this same `submission_id`;
- the lead is a duplicate (`duplicate_lead`);
- another booking holds the normalized job number or the same `job_digits` (`job_number_taken`, with `existing_booking_id`).

The body is `{ ok: false, code: "app.conflict", error, reason, existing_booking_id }`. On the Call Lead path, a match that `linkedLeadStillEligible` turns pending because the lead is booked, cancelled or a duplicate also refuses with that reason; those refusals carry no `existing_booking_id`. A held job number on that path refuses with `job_number_taken` and the holder's id. A Call Lead that simply did not match still files leadless with a reconciliation case. Without the flag, the historical upsert is unchanged. A replay whose booking was since deleted answers **409** "The booking filed by this submission no longer exists".

**Changed job number (Owner, 2026-12-17).** With the flag, a job number that differs from the linked lead's (compared by `jobNumbersEquivalent`, both present; a prefix variant such as `P5562401` vs `5562401` is the same job) needs `job_no_override_reason`, 10–500 trimmed characters. Without it the request is refused with 400 (`requiredJobNoOverrideReason`). The reason is stored once on the booking (`job_no_override_reason`) and recorded in the booking's EntityChange history. It is not updated by later job edits or relinks. A valid reason sent with matching job numbers is not stored. **Known gap:** Admin compares job digits since December 21 (`sameJob`), so it asks for no reason when only the prefix differs, and this check then answers 400.

**Replica proof** (`bookingJobNumber.replica.test.ts`): two simultaneous flagged creates for one lead, one of them with a different job number (so only the transaction's write conflict on the lead can settle it), give exactly one booking and a `lead_already_booked` refusal. A booking whose lead `booked` mirror is missing is refused and left unchanged. The changed-job reason is stored and audited.

**Replay.** A retry with the same `submission_id` replays the stored command without running it. `runExistingCreateBookedLeadFromSource` then answers with the booking that command created (`replayedFromSourceBooking`): the same shape as the first response, plus `replayed: true` and any `reconciliation_case_id`. A retry with a changed body under the same key is still the idempotency conflict.

**Job number collision on any `/api/v1` create path.** A write that hits the unique `normalized_job_no` or `job_digits` index, for example a leadless or referral retry after a lost response, answers **409** `{ code: "app.conflict", reason: "job_number_taken" }` from `sendError` instead of a raw 500. Only BookedLead's own indexes (`booked_lead_normalized_job_no_unique` or `normalized_job_no_1`, and `booked_lead_job_digits_unique`, single key, on `booked_leads`) match, and it logs a warning; Granot compound indexes that include `normalized_job_no` do not.

**Unmatched Call Leads:** no booking path creates one any more; `resolveBookingSourceLead` answers 409 instead. Sheet Sync skips a misleading Calls-tab row for the historical `created_on_unmatched: true` stubs (`jobPlanner.ts`). Distinct from [No-Sync Lead](../../operations/shared-glossary.md).

## Job Number validation (Owner rule, 2026-11-20)

**Owner decision, 2026-11-21: minimal enforcement.** "Don't make Granot records part of enforcement. Minimal enforcement of having a job number." The classifier below is unchanged and still names every problem. In `enforce`, though, a Booking write is refused **only** when its Job Number is missing or empty (reason `missing`). Every other reason (`no_digits`, `multiple_numbers`, `mixed_token`, `digit_core_length`) is recorded and never blocks, in any mode. Bookings written by the Granot lifecycle are never blocked, not even for `missing`; their problems are only recorded. Those are Confirm, lead and Leadless (`granotLifecycle/bookingConfirmation.ts`), and Referral creation (`granotLifecycle/referralBooking.ts`). `shadow` behaves as before. The one decision is `jobNumberEnforcement(mode, reason, origin)` in `bookings/bookingJobNumberGuard.ts`:

| Mode | Write origin | `missing` | Any other reason |
|---|---|---|---|
| `shadow` | any | recorded | recorded |
| `enforce` | standard (every non-Granot path) | **blocked (422)** | recorded, `exemption: reason_not_enforced` |
| `enforce` | `granot_lifecycle` | recorded, `exemption: granot_lifecycle` | recorded, `exemption: granot_lifecycle` |

The origin is carried explicitly, never inferred from field values. Each Granot lifecycle site calls `markGranotLifecycleBookingWrite(booking)` (a `$locals.jobNumberOrigin` marker) before `save`, and the model hook passes the origin to `checkBookingJobNumber`. Query writes are always the standard origin, because no Granot lifecycle path writes `job_no` by query. `bookingJobNumberWriters.test.ts` fails if a Granot lifecycle Booking create is unmarked, or if a Granot lifecycle file adds a Mongoose query write to `booked_leads`. The rule version stays `booking-job-number-v1`: the classifier did not change, and enforce records are told apart by their `enforced` and `exemption` fields.

One non-Granot path can create a Booking without a Job Number: `createBookedLeadFromSourceInTransaction` for a Best Relocation CallLead import. `call_job_no` is optional only there (step 5 above). That ingestion is retired; in `enforce` such a write would be refused. Employee Booking preparation refuses a missing Job Number itself (`ValidationError`) before the rule runs. Production, read-only on 2026-11-21:

- last 60 days: 319 Bookings created (246 lead, 55 Leadless, 18 Referral), 0 with a missing or empty `job_no` and 0 with any rejection reason;
- all time: 0 jobless Bookings among 1,080.

The classifier (`classifyBookingJobNumber`) defines a valid Job Number. The rule is `classifyBookingJobNumber` (`bookings/bookingJobNumber.ts`, version `booking-job-number-v1`). It runs on `normalizeJobNo` output (NFKC, punctuation and whitespace runs to one space, uppercase):

- exactly one token contains a number: an optional ASCII letter prefix and **4–9 ASCII digits** (the digit core);
- a bare digit token may follow one letters-only token (a separated prefix, `P-5556759` → `P 5556759`);
- every other token is letters only (Granot annotations such as `NEW`, `VIP`, `RIGOS`).

Rejected, with a reason: `missing` (absent, empty or punctuation only), `no_digits` (free text such as a name), `multiple_numbers` (`EJBA03-LL-20260908-A`), `mixed_token` (`5556759A`, `LNS03W01`) and `digit_core_length` (fewer than 4 or more than 9 digits; a 10-digit value is a phone number).

**Valid classes, measured read-only on production 2026-11-20** (`ops/booking-job-number/replay.ts`, 416,215 stored values across the 21 collections and 40 fields in `ops/booking-job-number/sources.ts`: Bookings, Cancellations, Form and Call Leads, Record Links, Granot observations, case observations, webhook and archived receipts, booking and release cases and discrepancies, case statements, history archive chunks, booking reconciliation cases, source-row receipts and states, Contact Numbers, Outreach subjects, Daily Operations events):

| Class | Example | Values | Where |
|---|---|---|---|
| `prefixed` | `P5556818`, `RF5555499`, `AT5564415`, `EJBA5555555` (test) | 217,836 | Granot extension and collector, Bookings (603), Leads, Record Links, all Granot evidence |
| `digits` | `5556835` | 197,797 | Bookings (471), Form Leads (4,541), Granot webhooks and cases |
| `annotated` | `P5556759 new`, `P5556759 VIP`, `P5556759 VIP RIGOS` | 538 | July 2026 Form Leads (45) and their Record Links, Contact Numbers, Daily Operations |
| `separated_prefix` | `P-5556759` | 0 stored | accepted so a hyphenated entry is never refused |

All digit cores observed are 7 digits; no leading-zero or letter-suffix Job exists. 334 values needed normalization (lowercase annotations, whitespace). Rejected: only the two known bad Bookings and their derivatives (8 values): the September 8 employee-booking test (`6aa06db8…`, its test Call Lead `6aa06da7…` and its Daily Operations event) and the August 10 Booking whose `job_no` holds the customer's name (`6a7a47df…`). 36 empty strings (Granot observations, receipts and one Daily Operations event) are absent Job Numbers, not Booking inputs.

**Enforcement point.** `BookedLead` checks the rule in `pre("validate")` for a new Booking or a changed `job_no` (every create, update and reconciliation path saves a document: `createBookingFromLead` including from-source, `createLeadlessBooking`, `createExistingReferralBooking`, `submitEmployeeBooking`, `updatePendingEmployeeBooking`, `updateBookedLead`, `confirmGranotBooking`, Granot Referral). Query writes get the same check: an update that sets `job_no` through `$set`, `$setOnInsert` or a top-level key, or `$unset`s it (`updateOne`, `updateMany`, `findOneAndUpdate`, `findByIdAndUpdate`), and a replacement (`replaceOne`, `findOneAndReplace`), are checked and their `normalized_job_no` rewritten in step. Aggregation-pipeline updates and `$rename` of `job_no` cannot be checked and are refused outright; no code path uses them. The would-reject record names the Booking only for a single ObjectId `_id` filter, otherwise `unknown`. The raw `BookedLead.collection.updateOne` writers (`updateBooking`, Granot Update/Release/Connect, cancellation claim) never set `job_no`. An untouched legacy value is not re-checked, so cancellation, unrelated edits and deletion of an old record still work.

**Modes (runtime configuration in Mongo, never an env var).** `booking_job_number_control` `{ _id: "validation", mode }`. Missing or any value other than `enforce` reads as `shadow`:

- **Production runs `enforce` since November 21, 2026** ([record](https://github.com/jbell-rusty-vantage/vantage-movers-server/blob/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs/operations/NEXT-SESSION-RECORD-2026-11.md)).
- `shadow` (default): the write proceeds; one `booking_job_number_checks` document per Booking, reason and value length (`_id` `<booking_id|unknown>:<reason>:<length>`) records `verdict: "would_reject"`, `reason`, `write_path`, `value_length`, `rule_version` and timestamps. The value is never stored, hashed or logged: a rejected value is often a customer's name, and an unsalted hash of a name can be reversed by guessing. It is written in the caller's transaction, so an aborted write leaves no record. Expected volume: under 10 documents a year (2 bad values in 1,077 Bookings over five months); no TTL.
- `enforce`, recorded only (every exempt write in the table above): the write proceeds. Its `would_reject` record also carries `enforced: false` and `exemption` (`reason_not_enforced` or `granot_lifecycle`). A later `shadow` write to the same record removes both fields.
- `enforce`, blocked (`missing` from a standard write): the write throws `BookingJobNumberError` (`AppError`, HTTP **422**, code `booking.job_number_invalid`, message naming the reason). Both `/api/v1` and the Granot lifecycle admin routes answer `BookingJobNumberError.toHttpBody()`: `{ ok: false, code: "booking.job_number_invalid", error, issues: [{ path: "job_no", message: <reason> }] }`, plus `request_id` on the lifecycle routes. The Booking is not written. A `verdict: "rejected"`, `enforced: true` record is written outside the caller's transaction, best effort, so the refusal is counted although the transaction aborts. Its `_id` ends in `:rejected`, so it never shares a key with an in-transaction record.

Operator: `node --env-file=.env --import tsx ops/booking-job-number/control.ts status` (read-only: mode, `blocked_records` and `recorded_only_records`, recorded-only counts by exemption, and records grouped by blocked, reason, path, mode and exemption); `… set --mode=enforce --reason="…" --actor="…" --apply` (the Owner decides; `--mode=shadow` or deleting the document is the rollback).

**Equivalence (Pool admission and Booking validation only).** `bookingJobNumbersEquivalent` and `bookingJobNumberKey` compare digit cores by structure (the same token grammar, without the 4–9 digit write-time bound, so no equivalence that held before the rule is lost). For Pool admission's Booking hold and for this rule, `P5556759 NEW`, `P 5556759`, `RF5556759` and `5556759` are one Job. `bookingJobNumberFilter` reads `booked_leads` by exact keys plus one anchored digit-core regex, both with `$type: "string"` so the partial `normalized_job_no` index is usable.

Everywhere else still uses `jobNumberDigitCore` (`/^[A-Z]*(\d+)$/`), which gives a separated (`P 5556759`) or annotated (`P5556759 NEW`) key **no** core: cancellation correlation, employee-booking Lead matching, `equivalentNormalizedJobFilter` and the unique `normalized_job_no` index treat those keys as different from `P5556759`. Production holds 0 such Bookings (the 538 annotated values are on Leads and their derivatives). **Follow-up, not in this change:** extend the employee-booking and cancellation cross-path matching to these classes, or canonicalize the stored key, with a backfill.

**Normalization invariant.** Pool admission reads Booking Jobs only through `normalized_job_no`, so every Booking's key must equal `normalizeJobNo(job_no)`. `runBookingJobNormalizationInvariant` (`bookings/bookingJobNormalizationInvariant.ts`) checks it from `/api/cron/booking-reconciliation-rematch` (every five minutes, the Booking service's own cron, whatever the rematch setting), throttled to once per 55 minutes. It reads `booked_leads` once (the candidates whose raw and normalized text differ or whose key is missing; 1,077 Bookings and 1 candidate on 2026-11-20), stores `{ _id: "normalization_invariant", checked_at, drift_count, booking_ids }` in `booking_job_number_control`, and logs `booking.job_number.normalization_drift` at error level when the count is above 0. The scan has a 15-second `maxTimeMS`. A failed or timed-out scan records `last_attempt_at` and `last_failure` and keeps the last completed result. The throttle reads `last_attempt_at`, so a slow member is rescanned hourly, not every five minutes. A failure is logged and never blocks the rematch. `control.ts status` shows the last cron result and a live count. **Any change to `normalizeJobNo` must ship with a `normalized_job_no` backfill of `booked_leads` that runs before the change deploys**; otherwise every Booking whose key changes stops holding its Lead by Job until the backfill runs.

**Reading the records.** `control.ts status` lists them by reason. Plausible spellings that never appeared in the replay fail this rule and would show up there first; `enforce` records them and lets them through: `P5556759-1` and `P5556759 (2nd)` (two numbers), `5,556,759` (three numbers), `5556759A` (letters after the digits) and a Cyrillic `Р` prefix (not ASCII).

## Sheet Sync

| Path | Resource | Operations |
|------|----------|------------|
| Lead-attached create | `booking_chain` | `booked_lead.create` |
| Lead-attached re-book / upsert | `booking_chain` | `booked_lead.upsert` |
| Lead-attached update | `booking_chain` | `booked_lead.update` |
| Lead-attached delete | tombstone `delete_booked_lead` + optional `source_lead` | `delete_booked_lead` |
| Referral create / lifecycle update | `booked_lead` | `referral_booking.create`, `referral_booking.update` |
| Leadless create (Best Relocation import) | `booked_lead` | `leadless_booking.create` |
| Owner Precise Form pending / Owner leadless | `booked_lead` | `owner_booking.create_pending` |
| Granot Confirm attached | `booking_chain` | `booked_lead.create` |
| Granot Confirm Leadless | `booked_lead` | `granot_booking.create_leadless` |
| Granot Update attached | `booking_chain` | `booked_lead.update` |
| Granot Update Leadless | `booked_lead` | `booked_lead.update` |
| Granot Connect Booking to Lead | `booking_chain` | `booked_lead.connect_lead` |
| Leadless or Referral update (PATCH) | `booked_lead` | `booked_lead.update` |
| Owner backfill | `booked_lead` | `owner_backfill.create` |
| Lead update with booking | `booking_chain` or `source_lead` | from `refreshAttachedBookingFromLead` |

**Booking Chain** refreshes **Master Booked** (`Booked Deals` tab) and the linked source lead row. The Source cell (`bookedLeadSourceCell`) prints `source_granularity.label` first, then "Referral", then the entered label, then the company's label; never a company slug that maps to a known company. Details: [`google-sheets.md`](./google-sheets.md), [`sheet-sync.md`](./sheet-sync.md).

[Booking Chain](../../operations/shared-glossary.md) + ordinary [No-Sync Lead](../../operations/shared-glossary.md): Booked Deals still writes the Mongo Lead ID. The matched source Lead must not upsert Forms or Calls — same `planSourceLead` / `syncSourceLead` `noSyncAppliesToNormalTabs` predicate. Duplicate / Bad routing on that Lead is unchanged. Do not gate only `persistSheetSyncIntent`.

## Warnings and events

- **Warnings:** zero binder per agent (`buildBookedLeadWarnings`) — non-blocking.
- **Events:** `booking.created`, `booking.upserted`, `booking.duplicate_submission_ignored`.

## Lifecycle revision

`domain_revision` defaults to `0`. `change_history_started_at` is a write-once server boundary. Public/admin DTOs cannot set revision metadata. Canonical Booking/leadless/Referral create/update/delete adapters persist append-only `EntityChange` rows and stamp `last_change_*` in the executor transaction. One Booking per normalized Job Number remains the unique partial index contract; collisions block unique-index apply.

## Tests

- `bookingMirror.test.ts` — `claimAvailableLeadForBooking` concurrency + no CPL rewrite; `preserveExistingCpl`
- `indexedJobLookup.replica.test.ts` checks that indexed Job Number aliases return the same rows as the original regex lookup on MongoDB.
- `bookingJobNumber.test.ts` — the Job Number rule per class and rejection reason, equivalence keys and the Booking job filter.
- `granot-lifecycle-admin.routes.test.ts` — Owner Confirm answers 422 `booking.job_number_invalid` with the reason.
- `salesOutreach/pool/poolBookingRead.replica.test.ts` and `ops/pool-production/shared-duty.replica.ts` — Pool admission's Booking hold by `lead_ref` and by every valid Job class, and an index-only plan.
- `bookingJobNumberWriters.test.ts` — inventory of every raw `booked_leads` reader and writer (`BookedLead.collection`, `collection("booked_leads")`, `collection(BookedLead.collection.collectionName)`); no raw write may set `job_no`, including through a prebuilt object or local helper.
- `bookingJobNumber.replica.test.ts` — the model hook in shadow and enforce (transaction-scoped record, abort leaves none, query updates) and 422 from `createBookingFromLead`, `createLeadlessBooking`, `createExistingReferralBooking`, `updateBookedLead`, `submitEmployeeBooking`, `updatePendingEmployeeBooking`; Granot Confirm and Referral enforce cases live in `bookingConfirmation.replica.test.ts` and `referralBooking.replica.test.ts`.
- `ownerBackfillBooking.replica.test.ts` — the backfill writer's guards, plus a no-lead edit, the Owner-only update fields, a refund cancellation and the rollback delete
- `bestRelocationImportGuard.test.ts` — source-company fence
- `agentAllocation.service.test.ts` — inactive-agent resolve + receiver attribution
- Domain-command adapters in `domainCommands.test.ts`
- `ownerBookingAttach.test.ts`, `bookedLeadFromSource.service.test.ts`, `leadlessBooking.service.test.ts` — Owner Exact Job Booking Attach, pending `owner_booking` case, no Unmatched Call Lead on the Owner path
- `connectLead.test.ts` — connectable booking (any origin) / eligible Lead fences, source label scope, override reason
- `connectLeadCandidates.test.ts` — empty `q` is an empty page; non-connectable booking is `IDENTITY_CONFLICT`
- `connectBookingToLead.replica.test.ts` — happy-path EntityChange + sheet intent, pending case resolved with the link (or left pending when refused) (skipped unless the Booking-command flag is on)
- `employeeBookings/leadChangeEmission.replica.test.ts` — compatibility delete and source-resolver Lead changes (opt-in `LP03_REPLICA_TESTS=true`)

## Related services

- [`cancelled-lead.md`](./cancelled-lead.md) — **Cancellation** (lead-backed, leadless and Referral bookings). Confirm Granot Cancellation on Granot official Leadless succeeds without a Lead mirror ([`booking-reconciliation.md`](../granot-lifecycle/booking-reconciliation.md)).
- [`agent-allocation.md`](./agent-allocation.md) — **Agent Allocation**, **Binder**
- [`employee-bookings.md`](./employee-bookings.md) — public submit + Owner cases
- [`booking-reconciliation.md`](../granot-lifecycle/booking-reconciliation.md) — gated Confirm / Update / Referral / No Action
- [`analytics.md`](./analytics.md) — **Analytics** over bookings

## Do not bypass

- `resolveFromSourceAttach` (Owner Call Lead Exact Job Booking Attach; Form Lead / Best Relocation import still `resolveBookingSourceLead`) / `resolveLeadSourceAssignment` for from-source creates
- `resolveAgentAllocations`, `resolveTotalBinderAmount` for allocation writes
- `mirrorBookingToLead` / `clearBookingFromLead` / `claimAvailableLeadForBooking` for lead state
- `runSheetSyncWrite` + `persistSheetSyncIntent` / tombstone helpers for sheet-backed mutations
