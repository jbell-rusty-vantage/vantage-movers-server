---
okf_version: "0.2"
type: Reference
title: What each Granot priority code means
description: The Owner's meanings of Granot priority codes 0 to 8, recorded October 13, 2026, and where the Desk's own handling of them is defined.
tags: [sales-outreach-desk, granot-lifecycle]
status: current
stale_after: 2027-01-13
resource: src/services/salesOutreach/
applies_to:
  - src/services/salesOutreach/contacts/receiverFill.ts
  - src/services/salesOutreach/engine/evaluate.ts
  - src/services/salesOutreach/reads/queue.ts
  - src/services/granotHttpCollector/index.ts
  - src/services/granotHttpCollector/runWorkflow.ts
owners: [team:main-server]
sources:
  - id: lifecycle
    resource: sales-outreach-lifecycle.md
    title: What the desk does today
  - id: collector
    resource: services/granot-http-collector.md
    title: The HTTP collector the running automation still uses
generated:
  by: process:owner-instructions
  at: 2026-10-13T17:50:00Z
---

# What each Granot priority code means

## Priority meanings

These are the sales meanings of Granot’s priority codes. A rep changes the code in Granot. The desk does not move a lead from one priority to another.

| Code | Meaning |
| --- | --- |
| 0 | Newly assigned. Call, text, and email regularly, with the intention to connect. After 3 consecutive days with no connection, move the lead to Priority 2. |
| 1 | Working, quoted, in contact, and able to close. Highest priority. Update the notes and the contact every day. Make contact regularly, or keep it scheduled. Stay in contact until the sales process is finished. |
| 2 | The rep lost the lead or never made contact. A Priority 0 prospect who has not answered any correspondence after 3 days is placed here. A Priority 1 or Priority 3 prospect who has stopped responding for 3 days is placed here. Call cadence is one call a day. There is wiggle room: the move date may still be in the future. |
| 3 | The rep’s own category. Follow these leads up appropriately and do not forget them. Call cadence is one call a day, at the rep’s discretion. |
| 4 | Booked jobs only, before they are dispatched. A job booked and then placed on hold by customer service can still show here as follow-up. The file notes say when it is on hold. Operations and dispatch only. |
| 5 | Booked jobs only, after they are dispatched. No sales rep adds or removes any file from this priority. Operations and dispatch only. |
| 6 | Booked jobs that have been delivered and completed. Operations and dispatch only. |
| 7 | Bad email, bad phone, wrong number, or wrong person. The submitted contact information cannot reach the person. Vantage runs text and email campaigns on these leads to re-engage them if the contact information is updated or they engage with the campaign. |
| 8 | Booked elsewhere, said no, or passed the originally submitted move date without making contact. |

The list stops at 8. Granot also offers **9 Pool**, which has no Owner meaning here.

### What the Desk does with these codes

The stored `cadence.priority_map` decides, not a table in the code. See the [Outreach lifecycle](sales-outreach-lifecycle.md) for the cadence and the [Desk service](services/sales-outreach-desk.md#priority-pool-amendment--october-14-2026) for how priority 9 (Pool) works. Granot's scheduled runs bring the codes in: [collector](services/granot-http-collector.md). The Desk never writes a Granot priority.
