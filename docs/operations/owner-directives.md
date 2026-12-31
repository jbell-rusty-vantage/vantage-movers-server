# Owner directives

**Standing rules the Owner has set, or jbell acting as Owner.** This file is their home: every other page links here. If a rule and the code disagree, stop and ask jbell. Never soften a rule to match the code. Finished and replaced directives are in git history.

## Leads, calls and bookings

The [lead lifecycle guide](../knowledge/lead-lifecycle/README.md#locked-owner-directives-this-pack-enforces) holds the full text of the lead rules. In short:

- **Call Lead billing (Owner, 2026-11-03).** Only RingCentral inbound queue qualification may create a Call Lead, or make it eligible for Calls reporting and lead billing. Enrichment, a matching contact, a Granot job, a booking or an old sheet row never qualifies a call. Saved historical qualification stays valid. This holds for backfills too: link an existing lead, or file the booking with none (jbell, 2026-12-28). [Billing rules](../call-lead-billing.md)
- **Best Relocation (Owner, 2026-11-03).** The one-time final import is complete, and no further import is authorized. Its 69 historical Calls stay in reports. Keep the Source Company active: the Owner deactivates it separately.
- **Form and Call pairs (Owner, 2026-10-28; jbell, 2026-12-19).** A Granot update to a Form Lead mirrors the job, priority and receiver onto the same customer's qualified Call Lead. When the rep books the caller under a second Granot job, the **original Form is booked**, once the Owner confirms it. The Call stays on Duplicate Calls, unbilled. Never attach across different job numbers automatically. [Pairs](../knowledge/lead-lifecycle/form-call-siblings.md)
- **Every form reaches Granot (Owner, 2026-12-28).** Post every form that asks for Granot, repeats included, under its own source label, and let Granot handle duplicates. Our duplicate flag never blocks the post. On an error, keep trying while we still hold the customer's details. [Delivery and recovery](../knowledge/services/form-lead.md#delivery-and-recovery)
- **What Granot may do to leads (jbell, 2026-12-30).** Only `priority_updated` updates leads. `lead_created` creates and updates nothing: it is stored, and later it will start outbound calls from a voice agent. [Webhooks](../operations/granot-ingress-code-map.md#granots-webhooks-are-off)
- **Syncing in the browser extension (jbell, 2026-12-30).** Only the Owner or the manager syncs, and a sync only updates a lead. When a Booked row has no booking in Vantage, still update the lead and say "Lead not booked in our system". The Owner files bookings with the Precise Booking Form in Admin. More may follow once he gives feedback.
- **A booking always saves (Owner, 2026-12-28).** A booking goes through with or without a lead match, and a lead can be connected later. [Always save](../knowledge/services/bookings.md#always-save-lead_type-auto)
- **Bad forms on the sheets (Owner, 2026-12-07).** A Form marked bad stays on Forms and also appears on Bad Form Leads, even when hidden. The only exception is the reason Duplicate Forms, which belongs solely on Duplicate Forms.
- **Calls tab (Owner, 2026-11-20).** No backfill or major change on the Master Leads Calls tab. The Owner handles removals there by hand.
- **Main Site line (jbell, 2026-12-28).** Calls to (888) 477-9232 stay in Mongo and never reach a lead sheet. Their bookings still do. [Rule](../knowledge/lead-lifecycle/reporting-and-sheets.md#lines-kept-off-the-lead-sheets)
- **Lead cost (Owner, 2026-10-06).** Insights, Today and the Desk price every lead live from the feed's lead cost in Setup, never by adding up stamped `cpl`. [Insights](../knowledge/services/insights.md)
- **The Owner's workbook is the evidence for sales and refunds.** Read it, never change it. [The workbook](../knowledge/lead-lifecycle/owner-booking-workbook.md)

## Data and storage

- **Capacity decisions (Owner, 2026-11-17).** Use measured read and write rates and explicit scenario math to guide changes to storage, data models and server behavior. State the measurement window, units, assumptions and the business behavior each proposal keeps or changes. Start with Leads, Bookings, Cancellations and the two Master workbooks, then Sales Outreach.
- **Validated retirement (Owner, 2026-11-22, every service).** Records that grow with operation volume leave MongoDB only after the system proves they were used and their effect exists in the owning business record. They are packed to Google Cloud Storage, verified, catalogued and restorable by original ID, and kept 60 to 90 days (90 by default). Dedupe and replay fences stay in MongoDB for their bounded window. [Rule and status](../knowledge/validated-retirement.md)
- **Retired on December 29, 2026 (jbell).** Release cases, attaching RingCentral calls to Granot-created Calls, the Best Relocation tools, the October purge tool and the Google Cloud database backup. Granot's booking webhooks are [stored in Cloud Storage only](../knowledge/granot-lifecycle/capture.md#webhooks-that-are-only-stored).

## Code, tests and reporting

- **Lean, purposeful tests (Owner, 2026-11-21, every repository and every agent).** "Keep tests lean and purposeful. I do not want our tests to balloon again."
  - **A test is earned** only when it protects an Owner rule or business invariant, a fixed bug (one regression test), a safety guard (deletion, production writes, money, Call admission) or a public contract.
  - **One test per behavior.** Use table-driven cases. Never test framework or library behavior, restate the implementation, snapshot large outputs, or assert incidental details such as log text or key order.
  - **Extend before adding.** Add cases to an existing file rather than a new suite. When a change makes tests redundant, delete or merge them in the same PR.
  - **Replica tests** are for what needs real MongoDB: transactions, indexes, concurrency. Everything else is an offline unit test.
  - **Reporting.** Every PR states its test delta, with a one-line reason for each new test. Reviewers flag ballooning as a should-fix. `pnpm test` must not get meaningfully slower.
- **Clean code (jbell, 2026-12-29).** Code that people and agents can both read easily. `src/services/leads/formLead.service.ts` is the style reference, minus the bloat.
- **Reporting on work (Owner).** Center a report on progress toward the Owner's nearest goal: the outcome still needed, what this work closes, and the next blocker or proof. Keep implemented, tested, integrated and qualified distinct. Do not use activity counts or unsupported percentages as proof of completion.
- **Where new work goes (Owner, 2026-10-25).** Transportation pricing belongs in `vantage-operations-server`, on the same production database. Each service owns its own collections. Do not copy a rule into Admin, the extension, the websites or a second server.

## How decisions get made

- **Deciding for the Owner (jbell, 2026-12-20).** The Owner rarely gives requirements. jbell acts as Owner. Agents may work out what the Owner would want from his own records (his workbook, Master Leads, Master Booked), state the assumption, and proceed.
- **Current priorities (jbell, 2026-12-29), in order:** the landing pages and form submission; precise documentation with nothing that conflicts; clean code recommendations only, with no refactor PRs. The systems must be able to run without jbell.
