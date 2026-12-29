---
type: Reference
title: Owner booking intake and lead attachment
description: History pointer for the August and September 2026 owner booking-intake specs. The current overview is lead-lifecycle/booking-intake.md.
tags: [granot-lifecycle, spec, booking, owner-dashboard]
status: draft
stale_after: 2027-02-28
resource: docs/granot-lead-lifecycle/owner-booking-intake-and-lead-attachment-specification.md
applies_to:
  - docs/granot-lead-lifecycle/owner-booking-intake-and-lead-attachment-specification.md
  - src/services/granotLifecycle/bookingConfirmation.ts
  - src/services/granotLifecycle/confirmAttachment.ts
  - src/services/granotLifecycle/bookingOwnerCommands.ts
  - vantage-admin/components/granot-lifecycle/booking-command-form.tsx
  - vantage-admin/components/granot-lifecycle/booking-update-form.tsx
  - vantage-admin/components/granot-lifecycle/referral-booking-form.tsx
  - vantage-admin/components/granot-lifecycle/official-binder-agents-fields.tsx
  - docs/owner-booking-intake-presentation/owner-booking-intake-presentation-specification.md
  - vantage-admin/app/(dashboard)/intakes
  - vantage-admin/components/intakes
  - vantage-admin/components/dashboard/needs-you.tsx
  - vantage-admin/app/(dashboard)/bookings
  - vantage-admin/app/(dashboard)/manual
  - vantage-admin/components/bookings/booking-stored-lead-section.tsx
  - vantage-admin/components/manual/connect-booking-section.tsx
  - src/services/granotLifecycle/connectBookingToLead.ts
owners: [team:main-server, team:vantage-admin]
sources:
  - id: spec
    resource: docs/granot-lead-lifecycle/owner-booking-intake-and-lead-attachment-specification.md
    title: Owner booking intake and lead attachment
  - id: presentation
    resource: docs/owner-booking-intake-presentation/owner-booking-intake-presentation-specification.md
    title: Owner booking intake presentation
generated:
  by: process:docs-keeper
  at: 2026-09-14T20:56:00Z
---
# Owner booking intake and lead attachment

**For how booking intake works today, read the [booking intake overview](../lead-lifecycle/booking-intake.md).** Rules for cases and Owner commands are in [booking-reconciliation.md](./booking-reconciliation.md). This page only says which specs shaped them and where to read those specs.

The spec files left the working tree. The [spec hub](./spec-hub.md#removed-source-paths) gives the `git show` command for each folder.

| Spec | What it settled | Status |
| --- | --- | --- |
| `granot-lead-lifecycle/owner-booking-intake-and-lead-attachment-specification.md` | One Binder split evenly between at most two Agents; Confirm without a required Lead; Connect Booking to Lead | Landed. Owner-intake unmasking was never built |
| `granot-lead-lifecycle/release-into-booking-intake-specification.md` | Release lands on the booking case | Landed. **Wins on Release routing** |
| `booking-intake-lead-attachment/` (BILA-01 to 03) | Search by any known contact; optional Lead on Confirm; Connect from Bookings | Landed |
| `exact-job-booking-attach/` | Precise Form and employee pending bookings are not Granot official Leadless, so Connect refuses them | Landed; the Connect refusal was removed December 29, 2026 |
| `referral-review-release-first/` | A Referral review may start from a Release | Landed. No action no longer needs a live policy (#298) |
| `owner-booking-intake-presentation/` | No action from the list on reviews; Confirm Granot Cancellation stayed off `/intakes` | Changed since: the finish sheet now offers it on a review whose latest event is a Release |

Paths are under the server's former `docs/`. Connect Booking to Lead is on Admin's Bookings pages, not on `/intakes`: [bookings.md](../services/bookings.md#5-granot-owner-confirm--update--official-leadless).
