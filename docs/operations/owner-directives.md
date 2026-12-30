# Owner directives (workspace snapshot)

This is an exact copy of the workspace `AGENTS.md`, which lives outside every git repository, plus the Owner's reporting directive. It exists so that cloud sessions, which clone only this repository, still see the locked Owner rules. The workspace file stays canonical. When it changes, refresh this snapshot in the same session and update the date.

- Snapshot taken: 2026-11-21, from workspace `AGENTS.md`. Relative links below are workspace-relative.
- Reporting directive source: the Owner's `~/.codex/AGENTS.md`, also referenced by the Owner's global `~/.claude/CLAUDE.md`.

## Owner reporting directive

When reporting on a codebase, center statements on progress toward the owner's nearest active goal. Lead with the outcome still needed, what this work closes, and the next remaining blocker or proof. Keep technical precision and distinguish implemented, tested, integrated and qualified behavior; do not substitute activity counts or unsupported percentages for completion evidence. Relate maintenance, reviews and documentation to the goal they enable. Apply this to progress updates, final reports, handoffs and delegated-agent briefs.


## Workspace AGENTS.md (verbatim)

This workspace is a multi-repo folder for Vantage Movers. Shared language lives here. Runtime code lives in the packages below.

## GitHub accounts

- `jbell-rusty-vantage`: the user's work account for Vantage Movers services.
- `Overton77`: the user's main account for biotech, AI Engineer, business, and personal projects.

Check each repository's Git remote to identify its owner; do not infer ownership from the currently signed-in browser or connector account.

## Shared

- **MongoDB Atlas guidance.** The eight official MongoDB skills are in [`.agents/skills/`](../../.agents/skills). Start with Query Optimizer for slow queries or index advice, Schema Design for data models, or Connection for pooling. The project MCP server `vantage-atlas` runs read-only in Codex and Cursor. Its launcher reads `MONGO_CLIENT_ID` and `MONGO_CLIENT_SECRET` from `vantage-main-server/MONGO.env` at startup. Install its pinned dependencies with `npm ci --prefix .agents/mongodb` when setting up another checkout and adjust the Codex server working directory for that checkout.

- **Server and MongoDB capacity decisions (Owner directive, 2026-11-17).** Use measured read and write rates and explicit scenario math to guide changes to storage, data models and server behavior. State the measurement window, units, assumptions and the business behavior each proposal preserves or changes. Start with Leads, Bookings, Cancellations, the Master Leads and Master Booked sheets and their tabs, then Sales Outreach. The project agent is storage_capacity_analyst.
- **Validated retirement (Owner directive, 2026-11-22; standing, every service).** Records that grow with operation volume (receipts, observations, job rows, events, attempts, logs) leave MongoDB only after the system proves they were used for their purpose and their lifecycle effect exists in the owning business record. Before removal they are packed to GCS through the Cloud Storage module (create-only, pinned generation + SHA-256 read-back, byte-identical decode), catalogued, and restorable by original ID; GCS keeps them 60–90 days (90 by default). Dedupe and replay fences stay in MongoDB for their hard-bounded window. Reference: [`docs/knowledge/validated-retirement.md`](../knowledge/validated-retirement.md); audit and next-session order: [`VALIDATED-RETIREMENT-AUDIT-2026-11-22.md`](VALIDATED-RETIREMENT-AUDIT-2026-11-22.md).
- **Lean, purposeful tests (Owner directive, 2026-11-21; standing, every repository and every agent).** "Keep tests lean and purposeful. I do not want our tests to balloon again." Applies to every change, review and agent brief.
  - **When a test is earned.** Only when it protects behavior that could realistically break:
    - an Owner rule or business invariant;
    - a fixed bug (one regression test);
    - a safety guard (deletion, production writes, money, Call admission);
    - a public contract.
  - **One test per behavior.** Use table-driven cases instead of near-duplicate tests. Never test framework or library behavior, restate the implementation, snapshot large outputs, or assert incidental details such as log text or key order.
  - **Extend before adding.** Add cases to an existing file rather than a new suite. When a change makes tests redundant, delete or merge them in the same PR.
  - **Replica tests** are for what needs real MongoDB: transactions, indexes, concurrency. Everything else is an offline unit test.
  - **Reporting.** Every PR states its test delta (added and removed) and a one-line reason for each new test. Reviewers flag ballooning as a should-fix. `pnpm test` time must not regress meaningfully; the server suite runs in about 85 s locally.
- **Glossary:** [glossary](./shared-glossary.md) — platform terms. Use these words. Do not invent synonyms.
- **Call Lead billing — Owner directive, 2026-11-03:** only RingCentral inbound queue qualification may create a Call Lead or make it eligible for Calls reporting and lead billing. A Form/Call sibling must already have qualified; enrichment, matching contacts, a Granot job, booking status, or an old sheet row never qualifies it. Remove manual and external-sheet Call creation and Granot Call `create_if_missing` (including BestRelocation Inbounds). Preserve legitimate saved historical RingCentral qualification without requiring perfect modern provenance. Official Booking/Cancellation rows remain reportable. Implementation and release evidence: [`vantage-main-server/docs/call-lead-billing.md`](../call-lead-billing.md).
- **Every form reaches Granot (Owner directive, 2026-12-28, relayed by jbell):** post every form that asks for Granot, repeats included, under its own source label, and let Granot handle duplicates. Our duplicate flag never blocks the post. On an error, keep trying while we still hold the customer's details. Rules: [`form-lead.md`](../knowledge/services/form-lead.md#delivery-and-recovery).
- **Form–Call sibling booking (Owner directive, 2026-12-19, jbell acting as Owner):** a customer with a website Form and a qualified Form Fill Call (same phone, same overarching Lead Source Company, within 45 days) is one customer. When the rep books the caller under a second Granot job, the **original Form is booked**: one Booking on Granot's job, credited to the Form, with the Form's job in `linked_job_nos`. The Call stays on Duplicate Calls, unbilled, and shows "Booked through the original Form" (`booked_via`), never `booked`. Different job numbers need the Owner's one-click confirmation, never automatic attachment. Past sales on the Call move one at a time with Owner approval (Move to the original Form). Reference: [`docs/knowledge/lead-lifecycle/form-call-siblings.md`](../knowledge/lead-lifecycle/form-call-siblings.md).
- **Deciding for the Owner (jbell, 2026-12-20):** the Owner rarely communicates requirements. jbell acts as Owner and agents may reason out what the Owner would want from his own records (his booking workbook, Master Leads, Master Booked), state the assumption, and proceed. The Owner's booking workbook is the evidence for sales and refunds: [`docs/knowledge/lead-lifecycle/owner-booking-workbook.md`](../knowledge/lead-lifecycle/owner-booking-workbook.md).
- **Autopilot is the top priority (jbell, 2026-12-20):** jbell is preparing to leave Vantage. Within days, the system must run without him: scheduled self-maintenance, precise alerts, cloud environments with e2e paths, and docs complete enough for a fresh agent. Prefer work that removes a manual step.
- **Best Relocation final-import owner clarification, 2026-11-03:** the one-time final external tracker reconciliation is an exception to the RingCentral-only rule above. Best Relocation has no RingCentral qualification queue. Use protected source evidence and canonical idempotent commands; adopt existing Calls before create, parse both checker columns and cross-reference Booked Deal responses/refunds. The owner HELD the preliminary 125 proposed new normal Calls for inspection: do not create them. The import originally moved Bad Forms exclusively to Bad Form Leads. The December 7 sheet placement rule below supersedes that behavior. Retire external ingestion and Granot creation policies after reconciliation, but keep the Source Company active; the owner will retire it separately. Canonical report: `vantage-storage-main/docs/lead-reporting-retirement/OWNER-CLARIFICATION.md`.
- **Latest Best Relocation scope, 2026-11-03:** ENTIRE source ingestion is held until the owner returns, including selective bad/duplicate rows. Finish and deploy other work, stop the external ingestion cron and Granot creation policies now, and complete the independent November 1 general Call backfill. Keep the Source Company active. Deferred shutdown must not be recorded as a successful final ingestion; later manual apply requires exact-checksum Owner release.
- **Best Relocation next-session ingestion direction, 2026-11-03:** source apply remains held in the handoff session. For the separate Owner-directed manual run, use `vantage-storage-main/docs/lead-reporting-retirement/NEXT-SESSION-INGESTION.md`: ingest bad/duplicate exception rows, every in-scope Booking even if leadless, uniquely high-confidence matched refunds, and missing normal Forms/Calls only with a definite Booking match. The old create preview does not implement this gate and must not be applied unchanged.
- **Best Relocation historical preservation:** the existing 69-record pre-cutover Call inventory has a closed ID + company/feed reporting compatibility rule (`best-relocation-legacy-reporting-v1`), not a new source import or fabricated RingCentral evidence. Preserve those records and flags while the entire manual source ingestion remains held; unknown new IDs still require approved source admission.
- **Best Relocation final reconciliation COMPLETE, Owner-return run 2026-11-03:** the Owner confirmed the next-session rules and requested completion. Fresh exact-checksum run `6aea79aa80506078c37279fe` completed through November 3, 7:49:27 p.m. New York: 272 exception Forms + 43 exception Calls created, zero new normal Leads, 495 correct unique Lead memberships, all ten scoped Bookings verified, unchanged same-plan replay and final connection completion recorded. Earlier hold directives above describe the prior session; they do not release another import. External ingestion and Granot creation remain retired. **Keep the Source Company active; the Owner deactivates it separately.** Final report: `vantage-storage-main/docs/lead-reporting-retirement/FINAL-RECONCILIATION-2026-11-03.md`.
- **ADRs:** `docs/adr/`
- **Tariff Adjustment spec:** `docs/tariff-adjustment/tariff-adjustment-specification.md`
- **Daily Operations spec:** `vantage-main-server/internal_hidden_docs/daily-operations/daily-operations-specification.md` — pack `README.md`. `internal_hidden_docs/` is gitignored, so the pack exists only in checkouts that have it.
- **Sales rep tracker — DECOMMISSIONED 2026-10-04.** It was never merged or deployed, and all of its branches are deleted locally and on the remote. The Owner-guided Sales Outreach Desk (below) replaces it. Do not build on it or recover it. Historical docs: `docs/sales-rep-tracker/`. Start with the specification and the implementation design (the engineering contract). Then read the checklist, the release runbook (deploy order, flag order, backfills, rollback, open gates) and the acceptance evidence. The server Service docs are `sales-contributions`, `sales-rep-tracker`, `sales-internal-messaging`, `sales-goals-and-earnings`, `granot-case-file` and `sales-assignment-cost`, under `vantage-main-server/docs/knowledge/services/`.
- **Server/admin slimming (2026-10):** `vantage-main-server/docs/server-admin-slimming/` — retired the historical database, OperationalEvents, Lead Conversations and the server AI/media pipeline, the Admin Audit Log and the legacy Outreach intelligence. **Shipped and purged 2026-10-04:** server `6123f85e`, Admin `058adbc`, MCP `bd93b18` deployed; production purge recorded in the ledger "Cutover" section (server `ecc76257`). Still owed: recreation checks at +30 min, +2 h and +1 day, the index-size follow-up, SLIM-11 capacity work, and deleting the retired env names from Vercel. Interim Sales Intelligence is Numbers + RingCentral Accounts. Retired Service docs carry `status: retired`.
- **Sales Outreach Desk (next build, 2026-10):** packet `docs/sales-outreach-desk/` in both repos (server canonical, admin mirror). Start at [`IMPLEMENTATION-PLAN.md`](../granot-automation-frequency/IMPLEMENTATION-PLAN.md); cloud team briefs `SERVER-TEAM.md` / `ADMIN-TEAM.md`; RingCentral design `RINGCENTRAL-CAPTURE.md`. Admin route `/outreach-desk`; assignment = `Lead.receiver_agent`; new `manager` role. **Visual:** the bubbly look of `references/manager-desk.webp` / `sales-rep-desk.webp` is required and deliberately differs from the existing Admin dashboard. Build it as a route-scoped desk token set (packet SPECIFICATION §5).
- **Outreach lifecycle repair — DONE 2026-10-06, all waves deployed:** `outreach-lifecycle-repair/` (plan, decision log, LEDGER). How the lifecycle works now: server Reference doc [`docs/knowledge/sales-outreach-lifecycle.md`](../knowledge/sales-outreach-lifecycle.md).
- **Insights / live lead cost (2026-10-06):** Analytics, Today's lead spend and the Desk's lead cost per rep price every lead live from the feed's lead cost in Setup (no stamped-`cpl` sums). Server Service doc [`insights.md`](../knowledge/services/insights.md); design `dashboard-redesign-proposal/09-analytics-redesign.md`.
- **"Job number pending" + Form/Call pairs (2026-10-28):** `job-number-pending-investigation/`.
  - **S1 fixed and deployed** (server `81ed47cc`).
  - **Next build:** FORM-CALL-PAIR-SPECIFICATION.md.
    - **P0:** an immutable `call_qualification` stamp gates the Calls tab and billing, and closes every non-RingCentral Call Lead creation path.
    - **P1:** link the pair, never store one job on two leads. The job holder is the Record Link owner; the partner shows the derived job. Booking prefers the holder, else the Form Lead. The desk merges the partner subject.
  - Owner decisions D1–D7 are open.
  - **2026-10-28 Owner override, SHIPPED 2026-10-29 (server `a14e4511`, admin `82bd4eb`, backfill 39 pairs):** FORM-SIBLING-UPDATE.md. A Granot update to a Form Lead now mirrors the job, priority and receiver onto the same customer's qualified Call Lead (`granot_form_sibling`). Booking intake prefers the Form Lead. The desk works the pair through the Form Lead. Call Leads are still created only by the RingCentral queue cron.
- **How to consume domain docs:** `docs/agents/domain.md`
- **Quality checkpoints:** user-level hooks for Claude Code, Cursor and Codex run a git-gated model triage after each turn. They then auto-apply clean-code and documentation passes in every repository that has a `.quality.config.json` (server and Admin).
  - Tooling: [`vantage-main-server/ops/quality/`](../../ops/quality).
  - Operator doc: [`vantage-main-server/docs/quality-checkpoints.md`](../quality-checkpoints.md).
  - Design and evidence: `quality-hooks/PLAN.md`.
  - **v2 accepted 2026-10-06, not started; both repositories paused until its F2 lands:** `quality-hooks/PLAN-V2.md`. Turn ends become evidence-only; a `finish-work` skill closes each task (docs in-session, clean-code delegated when warranted); session end and a daily sweep run bounded, budgeted model passes on Claude Code, Cursor and Codex alike; a `quality-checkpoints` v2 skill sets all of this up in any codebase. Evidence: `PROPOSAL-frequency-and-finish-work-skill.md`.
  - If a prompt carries a "Quality worker … applied edits" notice, re-read those files before editing them.
- **Environment variables:** server [`vantage-main-server/docs/knowledge/environment.md`](../knowledge/environment.md), operations [`vantage-operations-server/docs/environment.md`](../knowledge/environment.md), admin [`vantage-admin/docs/knowledge/environment.md`](../knowledge/environment.md). Read those inventories. Do not grep `process.env` to discover a name.

Attaching a package folder does **not** inject that package’s `.cursor/rules`. Use the pointers here.

## Codebases

| Package | What it is | Docs |
|---|---|---|
| `vantage-main-server` | Express API and system of record for leads, bookings, cancellations, and integrations | **Most refined.** OKF v0.2 — start at [`docs/index.md`](../index.md). Bodies: [`docs/knowledge/`](../knowledge). Pointer: `AGENTS.md` |
| `vantage-operations-server` | Separate Express/Vercel API for new Moving Operations and Analytics features; transportation pricing planned first | `README.md`, `AGENTS.md`, [`environment`](../knowledge/environment.md), `pricing plan` |
| `vantage-admin` | Owner/admin Next.js dashboard | `CONTEXT.md`, `.cursor/rules/`, `uxdocs/` |
| `granot_sync_extensions_and_services` | Granot CRM browser extension | [glossary](./shared-glossary.md), `.cursor/rules/` |
| `vantage-movers-clients` | Partner landing pages + Main Site (Turborepo) | `CONTEXT.md`, `.cursor/rules/project-organization.mdc` |
| `vantage-movers-mcp` | Remote MCP: Vantage API + read-only Mongo | `CONTEXT.md`, `README.md`, CLI deploy: `.agents/skills/deploy-vantage-movers-mcp/SKILL.md` |

Existing server behavior stays in `vantage-main-server`. Per the user's October 25, 2026 decision, new transportation pricing belongs in the separate `vantage-operations-server`, using the same production MongoDB database (`vantagemovers`). Nothing is migrated from the existing server. Do not fork the same invariant into admin, extension, clients, or both servers; each service owns its domain and collections.

## Finding business logic (`vantage-main-server`)

1. **Catalog:** [`vantage-main-server/docs/index.md`](../index.md)
2. **Filter:** `cd vantage-main-server && pnpm okf:query --type Service` (optional `--tag`, `--status`, `--stale`, `--json`)
3. **Concept search:** Grep [`vantage-main-server/docs/knowledge`](../knowledge) — `okf:query` is a frontmatter filter, not full-text. Tags are clusters (`form-lead`, `granot-lifecycle`), not concepts (`duplicate`).
4. **Read** the matching Service. Do not invent invariants from `src/` first.
5. **Glossary:** [glossary](./shared-glossary.md)

- **Form sheet placement, 2026-12-07:** A form marked bad remains on Forms and appears on Bad Form Leads, even when hidden. The only bad-reason exception is Duplicate Forms (including historical Duplicate and Duplicate Form), which belongs solely on Duplicate Forms. Use Duplicate Forms as its display label in the Bad Lead column.
