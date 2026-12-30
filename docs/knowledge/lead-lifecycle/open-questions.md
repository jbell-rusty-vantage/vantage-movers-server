---
okf_version: "0.2"
type: Reference
title: Lead rules the Owner has not settled
description: Places where the code makes a choice that no Owner rule covers. What the code does today, and the question.
tags: [lead-lifecycle, owner, billing]
status: current
stale_after: 2027-03-31
resource: docs/knowledge/lead-lifecycle/
applies_to:
  - src/services/leads/**
  - src/services/insights/facts.ts
owners: [team:main-server]
---

# Lead rules the Owner has not settled

The code makes a choice in each case below, and no [Owner rule](../../operations/owner-directives.md) covers it. Checked against the code on December 29, 2026. Document the behavior as it is. Do not change it without the Owner's answer, and delete a row once it is settled.

| What the code does today | The question |
| --- | --- |
| Insights charges the full lead cost for a bad Form that is not a duplicate (`insights/facts.ts`) | Should bad Forms cost anything? |
| A bad Form still turns the same customer's call into a Form Fill, so the call is not billed (`hasFormFillForCallLead` skips only duplicate Forms) | Should a bad Form do that? |
| `form_fill` never clears, even if the Form is later deleted, marked bad or found to be a duplicate | Is that intended? |
| An overnight call is a Bad Call only when its final result is Missed. An overnight voicemail of 120 seconds or more stays billable (`callLeadReportingDisposition.ts`) | Should overnight voicemails count as bad calls? |
| `PATCH /api/v1/call-leads/:id` lets staff set or clear the 90-day duplicate flag by hand | Keep it? |
| The Outreach Desk does not check that a Call Lead qualified through RingCentral (`salesOutreach/subjects/eligibility.ts`) | Should unqualified historical calls stay off the Desk? |
| A hand-removed row of a billable call comes back on that lead's next sheet update | The Owner removes Calls-tab rows by hand. Should they stay gone? |
