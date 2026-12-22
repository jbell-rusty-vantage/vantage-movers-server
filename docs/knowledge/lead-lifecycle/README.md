---
okf_version: "0.2"
type: Reference
title: Lead lifecycle
description: Current rules for RingCentral Call Lead creation, duplicate calls, Form Fill, automatic duplicate forms, bad reasons and Master Leads tab placement.
tags: [lead-lifecycle, form-lead, call-lead, duplicate, duplicate-calls, duplicate-forms, form-fill, bad-lead, ringcentral, granot-lifecycle, sheet-sync]
status: current
stale_after: 2027-01-20
resource: docs/knowledge/lead-lifecycle/
verified_at: 9955430d
reverified_at: 95743490
applies_to:
  - src/services/leads/**
  - src/services/domainCommands/**
  - src/services/ringcentral/**
  - src/services/granotLifecycle/**
  - src/services/bookings/**
  - src/services/employeeBookings/**
  - src/services/cancellations/**
  - src/services/sheetSync/**
  - src/services/googleSheets/**
owners: [team:main-server]
sources:
  - id: brief
    resource: docs/operations/LEAD-LIFECYCLE-DOCUMENTATION-BRIEF.md
    title: Owner directive and Track B contract, November 20
  - id: disposition
    resource: src/services/leads/callLeadReportingDisposition.ts
  - id: tabs
    resource: src/services/googleSheets/expectedSheetTabs.ts
  - id: glossary
    resource: ../CONTEXT.md
    title: Platform glossary
---

# Lead lifecycle

## Which record goes to which tab?

| Operator question | Processing rule |
| --- | --- |
| Can an operator create a Call Lead? | Current application paths mint Calls only from a qualified, finished RingCentral Detailed Call Log record. It needs an inbound voice call, a caller number, an effective mapped queue route and qualifying elapsed time. At exactly 120 seconds the vetter requires precise duration evidence. Admin/API manual creation is closed. Direct database access is outside these processing paths. Historical Best Relocation admissions still count for reporting. [Call minting and admission](call-leads.md) |
| When does a repeat caller go to Duplicate Calls? | A distinct qualified call matches an earlier admitted Call whose stored duplicate flag is false or absent, with the same normalized caller phone and exact Source Granularity. The 90-day window includes its lower bound and excludes the current timestamp. Replaying the same physical call does not create a repeat. [90-day Call rule](duplicates-and-form-fill.md) |
| A Form customer called, the rep opened a second Granot job and booked it. Which lead is booked? | **The original Form** (Owner, December 19). One Booking on Granot's job B, credited to the Form, with job A in `linked_job_nos`. The Call stays on Duplicate Calls and shows "Booked through the original Form" (`booked_via`). Intake shows an "Original Form · same customer" card; a sale already on the Call uses **Move to the original Form**. [Form–Call siblings](form-call-siblings.md) |
| A caller also submitted a form. Which record moves? | A non-duplicate Form with the same normalized phone under the same overarching Source Company qualifies the admitted **Call** as a Form Fill. Either arrival order works across feeds of that company, with no time limit. The Call goes to **Duplicate Calls** and is nonbillable. The Form follows its own rules. [Form Fill](duplicates-and-form-fill.md) |
| What makes a form an automatic duplicate? | Intake compares an earlier non-duplicate Form in the same exact Source Granularity by normalized phone **or** normalized email, within the applicable April 30, 2026 cutoff cohort. There is no rolling 90-day Form window. See the detailed rule for creation paths, including Granot. [Form duplicate rule](duplicates-and-form-fill.md#form-duplicate-rule) |
| Where does a marked bad lead go? | A Form marked **Duplicate Forms** goes only to **Duplicate Forms**. Every other bad reason writes **Forms** and **Bad Form Leads**, including hidden Forms. Column U, **Bad Lead**, shows the reason. A Call has no manual bad-reason field. Confirmed overnight missed Calls and trusted historical bad-call reviews can go to **Bad Call Leads**. A repeat, Form Fill or trusted duplicate-call review takes precedence and sends the Call to **Duplicate Calls**. [Bad-lead rules](bad-leads.md) |

Automatic duplicate classification stores a Form's `duplicate` flag. Marking it with the `duplicate_form` bad reason changes its sheet placement without setting that flag. Insights uses the stored flag for duplicate pricing. A row on Duplicate Forms alone does not establish zero CPL.

**How does a booking get in, and what is waiting on whom?** Every way in, To finish, No action, job digits and booking source: [Booking intake overview](booking-intake.md).

## Find the rule from the terminal

Run these exact-tag OKF queries from the server repository root.

```sh
pnpm okf:query --type Reference --tag duplicate-calls
pnpm okf:query --type Reference --tag duplicate-forms
pnpm okf:query --type Reference --tag form-fill
pnpm okf:query --type Reference --tag form-call-sibling
pnpm okf:query --type Reference --tag ringcentral
pnpm okf:query --type Reference --tag bad-lead
pnpm okf:query --type Reference --tag booking-intake
```

When Corepack cannot fetch pnpm, the same search runs offline with `node scripts/okf-query.mjs --type Reference --tag duplicate-calls`. The following terminal searches find the executable rules and their tests.

```sh
rg -n 'classifyRingCentralCallLeadDuplicate|vetRingCentralCallLogRecord' src/services/ringcentral
rg -n 'findDuplicateFormLeadMatch|hasFormFillForCallLead|getCallLeadReportingDecision' src/services/leads
rg -n 'expectedFormTabs|formBadReasonCell' src/services/googleSheets
```

## How to use the pack

| Question | Read |
|---|---|
| How does a Form Lead get created, priced and deleted? | [form-leads.md](form-leads.md) |
| How does a Call Lead get created, and what may never create one? | [call-leads.md](call-leads.md) |
| Why is this Lead a Duplicate Lead or a Form Fill? | [duplicates-and-form-fill.md](duplicates-and-form-fill.md) |
| Why is this Lead on Bad Form Leads or Bad Call Leads? | [bad-leads.md](bad-leads.md) |
| What did Granot change on this Lead? | [granot-effects.md](granot-effects.md) |
| How does a booking get in, which cases are open, who acts, and what did D1 to D8 decide? | [booking-intake.md](booking-intake.md) |
| How did this Lead become booked or cancelled? | [bookings-and-cancellations.md](bookings-and-cancellations.md) |
| Form and Call are the same customer (second Granot job): who is booked, and how do deposits stay single? | [form-call-siblings.md](form-call-siblings.md) |
| What does the Owner's own booking sheet (Booked Deals, QA Deals, Auto Deals, Refunds) say, and how do I cross-check Vantage against it? | [owner-booking-workbook.md](owner-booking-workbook.md) |
| Which tab, billable value and CPL does this Lead get? | [reporting-and-sheets.md](reporting-and-sheets.md) |
| What does this state mean to the Desk, Pool, Daily Operations, Insights, Numbers or the Job timeline? | [downstream-consumers.md](downstream-consumers.md) |
| Is every entry point, command, field writer and routing reader covered? | [COVERAGE.md](COVERAGE.md) |

The [shared glossary](../../operations/shared-glossary.md) preserves the November 17 vocabulary snapshot. Use this guide for current tab placement.

## Locked Owner directives this pack enforces

1. **RingCentral-only Call minting and billing (2026-11-03).** Only RingCentral inbound queue qualification may create a Call Lead or make it eligible for Calls reporting and lead billing. Enrichment, a matching contact, a Granot job, booking status or an old sheet row never qualifies a Call. Manual, external-sheet and Granot `create_if_missing` Call creation are closed. Saved historical RingCentral qualification stays valid.
2. **Best Relocation exceptions (2026-11-03).** The closed 69-record historical Call inventory (`best-relocation-legacy-reporting-v1`) and the one-time final import admission (`best-relocation-final-import-v1`, 43 Calls, 272 exception Forms) are the only non-RingCentral admissions. No further import is authorized.
3. **Form/Call pair (2026-10-28) and sibling mirror (2026-10-29).** Link the pair, never store one job on two Leads as separate truths. A Granot update to a Form Lead mirrors job, priority and receiver onto the same customer's admitted Call Lead (`granot_form_sibling`). Booking intake prefers the Form Lead. **Second Granot job (December 19):** a Call holding its own job B is still recorded as the pair (marker only), and a booking on job B credits the original Form ([form-call-siblings.md](form-call-siblings.md)). Call Leads are still created only by the RingCentral queue.
4. **Form Fill (confirmed November 20).** A qualified Call gets `form_fill: true` when a non-duplicate Form Lead has the same normalized phone under the same overarching Source Company (`lead_source_company`, else the legacy `source_company` slug), in either order and with no time window. It routes to Duplicate Calls, is not billable, and still receives Granot updates in place.
5. **Official Bookings and Cancellations stay reportable** without a Lead (Leadless Booking, Referral Booking).
6. **Master Leads Calls tab (November 20).** No backfill or major change on the Calls tab. The Owner handles removals and inspection there manually. Only RingCentral-queue-qualified Call Leads get minted and take part in the lifecycle. Pre-November-3 Calls and their rows are not removed retroactively; server reporting and billing still exclude Calls without admission, with no date cutoff.

## State model

Each Lead has one creation path and then a reporting disposition that is recomputed from its saved flags on every Sheet Sync delivery. The disposition is not stored.

```mermaid
flowchart LR
  subgraph Mint
    WP[WordPress / landing form] --> F((Form Lead))
    ADM[Admin create] --> F
    GR[Granot Lead Created<br/>createLeadFromGranot] --> F
    EB[Employee booking reconciliation<br/>createAndAttachReconciliationFormLead] --> F
    BRF[Best Relocation final import<br/>historical, Nov 3-4] --> F
    RC[RingCentral inbound queue<br/>>=120 s elapsed + caller phone] --> C((Call Lead))
    BRC[Best Relocation final import<br/>historical, Nov 3-4] --> C
  end
  F -->|duplicate-form bad reason| DF[Duplicate Forms]
  F -->|other bad reason| BFL[Bad Form Leads]
  F -->|other bad reason| FO[Forms]
  F -->|duplicate, not bad| DF
  F -->|ordinary syncable form| FO
  F -->|no_sync, not dup, not bad| NS1[no Master Leads row]
  C -->|no admission or created_on_unmatched| EX[excluded: no row planned]
  C -->|duplicate or form_fill or trusted duplicate review| DC[Duplicate Calls]
  C -->|trusted bad review or overnight missed| BCL[Bad Call Leads]
  C -->|admitted, none of the above| CA[Calls]
  C -->|no_sync on normal Calls| NS2[no Master Leads row]
  F & C -->|Booking attached| BK[Booked Deals]
  BK -->|Cancellation| CD[Cancelled Deals]
  CD -->|re-booked| BK
  F & C -->|deleteFormLead / deleteCallLead| DEL[row removed, tombstone]
```

Granot updates (job, priority, receiver, move date) change fields on a Lead in any state. They never mint a Call and never change a Call's tab by themselves. See [granot-effects.md](granot-effects.md).

## Reporting precedence summary

The [Form destination selector](../../../src/services/googleSheets/leadReportingTargets.ts), [Call reporting decision](../../../src/services/leads/callLeadReportingDisposition.ts) and [No-Sync predicate](../../../src/services/sheetSync/noSyncLead.ts) govern delivery at `95743490`.

**Form Leads** (first match wins)

| Condition | Expected tab on delivery | Insights pricing |
| --- | --- | --- |
| Effective bad reason is Duplicate Forms, including a trusted historical Duplicate or Duplicate Form note | Duplicate Forms only | Uses the canonical duplicate flag |
| Any other canonical bad reason or trusted bad-form review | Forms and Bad Form Leads | Uses the canonical duplicate flag |
| Ordinary duplicate | Duplicate Forms | Zero |
| Ordinary hidden Form | No Form tab | Uses the normal live rate |
| Ordinary syncable Form | Forms | Uses the normal live rate |

There is no Form `excluded` disposition in code. The stamped `cpl` on a Form is the full rate even when it is a duplicate; readers apply the $0. Detail: [reporting-and-sheets.md](reporting-and-sheets.md#billable-value-and-the-cpl-used).

**Call Leads** (first match wins):

| # | Condition | Disposition and tab | Billable |
|---|---|---|---|
| 1 | No admission (`hasReportingEligibleCall` false), or `created_on_unmatched: true` | `excluded`: no tab planned, and existing rows are left in place | no |
| 2 | `duplicate: true` (90-day repeat), `form_fill: true`, or trusted duplicate review | `duplicate_calls`: Duplicate Calls | no |
| 3 | Trusted `bad_call` review, or confirmed final caller-side Missed result arriving in [01:00, 07:00) America/New_York (`overnight_missed_call`) | `bad_call_leads`: Bad Call Leads | no |
| 4 | otherwise | `calls`: Calls | yes |

**No-Sync on Calls.** `no_sync` never changes the disposition or billing. The Sheet planner checks it first: when `no_sync: true`, the Call is not `duplicate: true`, and the disposition is not `duplicate_calls` or `bad_call_leads`, it deletes the Call's rows from all three Call tabs and upserts nothing (`sheetSync/noSyncLead.ts:noSyncAppliesToNormalTabs` L28–L33, `jobPlanner.ts` L141–L171). That includes an excluded Call without `duplicate: true`, whose rows are otherwise left alone. An excluded Call with `duplicate: true` keeps its rows even with `no_sync`. The November 20 snapshot contained no Call with `no_sync: true`. See [reporting-and-sheets.md](reporting-and-sheets.md#no-sync).

A duplicate Call retains its bad reason codes. On Forms, an effective bad reason takes precedence over the stored duplicate flag for sheet placement. Admission is decided by `src/services/leads/callLeadAdmission.ts:hasReportingEligibleCall` L52–L62: saved RingCentral qualification, the closed Best Relocation historical inventory, or the trusted final-import admission.

Booked Leads always plan Booked Deals; Cancelled Leads always plan Cancelled Deals (`planExpectedSheetTabs` L178–L203).

## December 7 backfill

On December 7, 2026 the operator checked 1,089 historical Bad Form Leads by Mongo ID and reason in Master Leads. Duplicate-reason moves covered every date. For all other bad reasons, the copy to Forms covered sheet timestamps from November 1 through December 7, inclusive.

| Historical rows | Verified placement |
| ---: | --- |
| 125 | Duplicate Forms only. Historical `Duplicate` and `Duplicate Form` labels now display as `Duplicate Forms` in column U. |
| 56 | Forms and Bad Form Leads, with the original reason on both. |
| 908 | Older non-duplicate-reason rows remained only on Bad Form Leads at the end of the backfill. |

The date limit applied to this one-time copy. A subsequent normal delivery uses the current routing table at any lead date. A placement audit can therefore report a missing Forms copy for an older historical row. The December 7 backfill authorized only the population above.

## Production snapshot, November 20

Read-only, 13:50–13:51 New York, after the session's Owner-approved Form-tab fixes and test-fixture purge. Full reconciliation with every difference explained: [COVERAGE.md](COVERAGE.md#production-reconciliation).

| Lead type | Total | By disposition |
|---|---:|---|
| Form Leads | 9,045 | Forms 7,817 · Duplicate Forms 192 · Bad Form Leads 1,035 · no_sync 1 |
| Call Leads | 2,118 | Calls 1,457 · Duplicate Calls 430 · Bad Call Leads 19 · excluded 212 |
| Booked Leads | 1,072 | 930 linked to a Lead, 142 without a Lead |
| Cancelled Leads | 14 | 9 linked to a Lead, 5 without a Lead |

## Track A

Track A (PR #243, merged as `15987e9c`) restored the scheduled Granot sibling catch-up and Record Link establishment for already-current Leads, with bounded follow-ups. PR #245 made Forms and Duplicate Forms exclusive on re-delivery and added a row-identity recheck before every positional Sheet update. The November 20 verification used `25aecf5e`. The affected sections of [granot-effects.md](granot-effects.md), [duplicates-and-form-fill.md](duplicates-and-form-fill.md), [reporting-and-sheets.md](reporting-and-sheets.md), [form-leads.md](form-leads.md) and [bad-leads.md](bad-leads.md) were re-verified and re-cited at `25aecf5e`. See the current routing summary above for the December 7 revision.
