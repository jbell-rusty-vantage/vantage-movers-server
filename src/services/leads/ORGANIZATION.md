# The leads folder

Length is a warning, not a rule: split a file when it has two reasons to change, never to satisfy a line count.

## One module per decision

The shared decisions already have their own modules. Do not fold them back into the Form Lead or Call Lead files, and do not split them further.

| Module | Decision it owns |
|---|---|
| `duplicateLead.service.ts` | Duplicate Form Lead match, and Form Fill on Call Leads |
| `leadCplResolution.ts` | CPL snapshot at ingestion and on correction |
| `leadLocation.service.ts` | Move Type and required location |
| `leadName.service.ts` | Name normalization |
| `leadSourceCompany.ts` | Source Company and Source Granularity assignment |
| `leadIngestionProvenance.ts` | Ingestion Origin and No-Sync on create |
| `wordpressFormSubmissionReceipt.ts` | WordPress Form Submission Receipt reuse |
| `leadPhoneMatching.ts` | Phone match sieve |
| `sourceLeadLookup.service.ts` | Finding the lead attached to a Booking |
| `receiverAgentWrite.ts` | Receiver agent write |
| `index.ts` | Public barrel. Routes and `v1.service.ts` import this, not the individual files |

RingCentral duplicate classification stays in `src/services/ringcentral/ringcentral-duplicate-guard.ts`. It is a Call Lead rule with a 90-day window. It does not belong in `duplicateLead.service.ts`.

## The two large files

`formLead.service.ts` and `callLead.service.ts` each hold arrival, correction and removal. If one is split, keep the public barrel, move one story per change, and go in this order: corrections, then removals, then arrival. Arrival goes last because it is the path every website quote takes. Do Form Leads before Call Leads.

Do not merge the two kinds. A Form correction refuses quoted and cubic feet on a Duplicate Lead, and a Call correction refuses marking a Booked Call Lead as a duplicate. A shared module would hide those rules.
