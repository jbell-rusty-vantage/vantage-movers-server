---
type: Service
title: Customer Service
description: Booking-time customer upsert from a lead or contact.
tags: [customer, booking]
status: current
stale_after: 2027-03-31
resource: src/services/customers/customerFromLead.service.ts
applies_to:
  - src/services/customers/customerFromLead.service.ts
  - src/routes/v1.routes.ts
owners: [team:main-server]
sources:
  - id: primary
    resource: src/services/customers/customerFromLead.service.ts
  - id: glossary
    resource: docs/operations/shared-glossary.md
    title: Platform glossary
generated:
  by: process:okf-docs-optimization
  at: 2026-08-22T02:54:00Z
---
**Platform glossary:** [glossary](../../operations/shared-glossary.md)  
**Primary code:** `src/services/customers/`  
**Domain terms used:** [Customer](../../operations/shared-glossary.md), [Booking](../../operations/shared-glossary.md), [Form Lead](../../operations/shared-glossary.md), [Call Lead](../../operations/shared-glossary.md), [System of Record](../../operations/shared-glossary.md)

# Customer Service

**System of Record:** MongoDB `customers` collection. Bookings reference **Customers** via `BookedLead.customer` (`ObjectId`); denormalized `customer_name` may also live on the Booking.

**Role:** Booking-time upsert helpers. A **Customer** is created or updated when a Booking is saved, never by lead ingestion alone. There are no customer routes.

## Module split

| File | Responsibility |
|------|----------------|
| `customerFromLead.service.ts` | Upsert from lead or booking contact — **no booking imports** (avoids cycles) |

## Stored shape (`Customer`)

| Field | Notes |
|-------|-------|
| `full_name` | Required display name |
| `normalized_name` | Lowercase trimmed name; indexed; set by upsert helpers |
| `phone_number` | Optional; primary match key when present |
| `email` | Optional; lowercased on upsert |

Virtuals: `booked_leads`, `cancelled_leads` (populate from admin detail).

## Booking-time upsert (`customerFromLead.service.ts`)

### Match key

1. **Phone present** (trimmed): `findOneAndUpdate({ phone_number }, …, { upsert: true })`. Phone is stored as submitted (no E.164). Test: `"(240) 555-0199"` matches on that exact string.
2. **No phone:** match on `normalized_name` (`trim().toLowerCase()` on `full_name`).

Phone on booking contact wins over linked lead phone. Email comes from `customer_email` when passed, else the lead; trimmed and lowercased when set.

### `upsertCustomerFromLead(lead, session?)`

- Returns `undefined` when lead has no non-empty `name` — booking may still proceed without `customer` ref.
- Name-only leads match `normalized_name` (test: `upsertCustomerFromLead allows name-only leads`).

### `upsertCustomerFromBookingContact(input, session?)`

- Used when booking supplies `customer_name` override (direct create, from-source, referral, leadless).
- Returns `undefined` when `customer_name` is empty after trim.
- Resolves phone: `customer_phone` → lead `phone_number`. Blank customer phone falls back to the lead (test).
- Optional `customer_email` overrides lead email.

Both helpers run inside booking transactions when a `session` is passed.

## Booking callers

| Flow | Customer path |
|------|----------------|
| `createBookedLead` | `customer_name` override → `upsertCustomerFromBookingContact`; else `upsertCustomerFromLead` |
| `createReferralBooking` / `createLeadlessBooking` | `upsertCustomerFromBookingContact` from contact fields (leadless skips when name blank) |
| `refreshAttachedBookingFromLead` | Re-upsert from updated lead; updates `booking.customer` when id changes |

See [`bookings.md`](./bookings.md) for when `customer_name` override is stored on the booking document.

## Invariants

- Booking customer linkage is optional when lead/contact lacks a usable name.
- Do not bypass upsert helpers for booking-time customer resolution.
- Phone match takes precedence over name match; phone strings are stored as provided (no E.164 normalization in this service).

## Tests

`customers/customerFromLead.service.test.ts` — phone match, lead-phone fallback, normalized-name match, name-only lead.

## Related modules

- Bookings: [`bookings.md`](./bookings.md), `bookingMirror.service.ts`
- Model: `models/Customer.ts`
