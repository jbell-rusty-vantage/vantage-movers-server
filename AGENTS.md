# AGENTS.md

Start with a task and a verified target:

- **[Today, callbacks and Outreach Desk](docs/operations/implementation-map.md#today-callbacks-and-outreach-desk)** traces the signed Pulse summary and its cutoff, callback credit and restoration, priority changes, Pool visibility, rep binder and performance versus lead cost. It links the current DTO fixtures and [offline checks](docs/operations/implementation-map.md#offline-checks-for-today-and-the-desk). Admin 7b records, 7c sign-in and Desk layouts live in `vantage-admin`. There is no new API for those visual changes.

- **[Workflow implementation map](docs/operations/implementation-map.md)** — exact routes, queues, primary services and proof paths for Form Leads and Call Leads through Booking, Granot schedules and webhooks, document retirement with GCS, and Master Sheets. Its **"Admin dashboard upgrade (December 2026)"** table lists the reads, save receipts and refusals the new Admin relies on: `sheet_sync` save receipts, `sheet-sync/job-status`, `record-status` and `queue`, Book lead's `require_unbooked_lead` refusals, the repeat-cancellation 409 and the SMS "off hours" chip.

- **[Optimization sequence and progress](docs/operations/SERVICE-OPTIMIZATION-ROADMAP.md)** — canonical service-by-service ledger. [Next-session prompt](docs/operations/NEXT-SESSION.md) names the current bounded work; update both at session close.

- **[Operate the server](docs/operations/README.md)** — workflow map, supported commands and remaining proof.
- **[Cloud sessions (Claude Code on the web)](docs/operations/CLOUD-SESSIONS.md)**: environments, variables, runtimes and the first-session checklist. Cloud clones do not include the workspace root, so read the **[Owner directives snapshot](docs/operations/owner-directives.md)** for the locked Owner rules.
- **[Local/Cloud setup](CLOUD_AGENTS.md)** — clean checkout, safe local API launch and real replica tests. No private `.env` is required. Use `pnpm dev` and verify `pnpm dev:identity` before any scoped local write.
- **[Granot webhooks are off](docs/operations/granot-ingress-code-map.md#webhooks-are-off-since-december-21-2026)** (since December 21, 2026): Granot turned them off because of security issues it encountered. To finish no longer fills from Granot, and new sales come from the Owner's sheet. Don't debug our webhook routes for the silence.
- **[Granot operator runbook](docs/operations/granot.md)** — trace one sealed action on a verified local replica.
- **[Sheet Sync runbook](docs/operations/sheet-sync.md)** — the first supported service CLI slice. Help works offline: `pnpm vantage -- help`. Diagnostics never authorize repair or production access.
- **[Booking intake overview](docs/knowledge/lead-lifecycle/booking-intake.md)** — how a booking gets in and what is waiting on whom: To finish cases and No action, Book lead, no-lead and Referral bookings, the Owner backfill, `job_digits`, `source_granularity`, decisions D1 to D8. Differences with the Owner's sheet: [Booking Compare and Conflicts](docs/knowledge/services/booking-compare.md).
- **[Form–Call siblings (second Granot job)](docs/knowledge/lead-lifecycle/form-call-siblings.md)** — one customer with a Form and a Form Fill Call: the booking credits the original Form even on a different job number. One Booking, the Call shows `booked_via` on Duplicate Calls, Move to the original Form for past sales. Rule: `src/services/leads/formCallPair.ts`.
- **[The Owner's booking workbook](docs/knowledge/lead-lifecycle/owner-booking-workbook.md)** — the Owner's hand-made "Booked Deal Form (Responses)" sheet (Booked Deals, QA Deals, Auto Deals, Refunds). It is his source of truth for sales and refunds, separate from Master Booked. Cross-check Mongo, Master Leads and Master Booked against it, read-only.
- **[Lead processing and Master Leads placement](docs/knowledge/lead-lifecycle/README.md)** — current rules for duplicate calls, Form Fill, RingCentral minting, bad reasons and duplicate forms. The November vocabulary snapshot predates the December 7 routing change.
- **[Shared vocabulary snapshot](docs/operations/shared-glossary.md)** — exact canonical workspace glossary for standalone clones; [provenance](docs/operations/shared-glossary.provenance.json). Internal relative links retain workspace semantics; use the task guide for executable navigation.

For deeper domain guidance:

- **`docs/index.md`** — OKF v0.2 catalog. Start here for Service / ADR / Reference concepts. Query with `pnpm okf:query`.
- **`.cursor/rules/`** — workspace rules (`*.mdc`) covering project organization, API/service
  boundaries, schema/CRUD contracts, the form-lead → Granot CRM flow, the Google Sheets sync
  process, RingCentral integration, and the branch/test/Vercel workflow.

## Quality checkpoints

See `docs/quality-checkpoints.md`. User-level hooks for Claude Code, Cursor and Codex start a
background checkpoint after a turn ends:
- a git-based gate skips insignificant changes;
- a model triage (Sonnet 5.5, Grok 4.7 or Codex, matching the tool in use) chooses a clean-code
  pass, a documentation pass, both or neither;
- the result is checked and auto-applied to the working tree (never staged or committed).

Nothing needs to be run per turn. If a prompt carries a "Quality worker … applied edits" notice,
re-read those files before editing them. `pnpm finish-work` forces a checkpoint now.
If `AGENT_QUALITY_CHILD=1`, you are inside the checkpoint worker: follow your stage prompt
and never invoke finish-work or start another quality worker.

## Code Review Rules

- **Lean, purposeful tests (Owner directive, 2026-11-21).**
  - A test earns its place only by protecting an Owner rule or invariant, a fixed bug, a safety guard or a public contract.
  - Write one table-driven test per behavior. Extend existing files before adding suites, and delete tests a change makes redundant.
  - Every PR states its test delta, with a one-line reason per new test. Flag ballooning as a should-fix.
  - Full rule: [owner directives](docs/operations/owner-directives.md).

- Report concrete regressions with a triggering scenario and affected path. Review the changed
  behavior and necessary callers, not unrelated formatting or speculative improvements.
- Preserve trusted owner gates, Zod contracts, Mongo/TEST_MODE boundaries, idempotency,
  and side-effect ordering. Keep business policy in services rather than transport handlers.
- Inspect SRP, dependency direction at external boundaries and names that reveal assumptions,
  account/source scope, units and side effects. Avoid unnecessary abstraction layers.
- Check the matching Service document and glob-scoped rule for drift. Do not rewrite locked
  lifecycle or sales-intelligence contracts to make an implementation appear compliant.
