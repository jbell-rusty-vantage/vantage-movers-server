# Vantage Main Server

Words we use across Vantage are defined once, in the [shared glossary](docs/operations/shared-glossary.md). Owner rules are in [owner directives](docs/operations/owner-directives.md).

## Employee Booking Reconciliation

- `employee booking submission`: public/employee intake command that always aims
  to create exactly one booking, even when lead matching is ambiguous.
- `booking lead reconciliation case`: owner-facing work item for attaching or
  correcting the source lead for an already-created employee booking.
- `employee booking origin`: `BookedLead.booking_origin === "employee_booking"`,
  used to scope idempotency, reconciliation, rematch, and cancellation parity.
- `matching unavailable`: technical matcher failure where Mongo remains writable,
  so the booking and reconciliation case still commit.
