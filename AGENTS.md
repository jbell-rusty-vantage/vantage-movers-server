# AGENTS.md

The Vantage main server: an Express API on Vercel and the system of record for leads, bookings and cancellations.

**Start here**

- **What to work on next:** [NEXT-SESSION](docs/operations/NEXT-SESSION.md), one page.
- **Run it safely:** [local and cloud setup](CLOUD_AGENTS.md). No private `.env` is needed. Use `pnpm dev`, and check `pnpm dev:identity` before any local write. In a cloud session, also read [Cloud sessions](docs/operations/CLOUD-SESSIONS.md).
- **How leads, calls, Granot and bookings work today:** [How it works now](docs/knowledge/lead-lifecycle/README.md#how-it-works-now). Granot's webhooks have been off since December 21, 2026; don't debug our routes for the silence.
- **Other repositories:** the landing page form is in [`vantage-movers-clients`](https://github.com/jbell-rusty-vantage/vantage-movers-clients), the dashboard in [`vantage-admin`](https://github.com/jbell-rusty-vantage/vantage-admin), and the error emails and daily report email in [`vantage-critical-alerts`](https://github.com/jbell-rusty-vantage/vantage-critical-alerts).
- **Use a clone made after December 30, 2026.** The Git history was rewritten that night, so never push from an older clone or worktree.
- **Rules the Owner has set:** [owner directives](docs/operations/owner-directives.md). Words we use: [glossary](docs/operations/shared-glossary.md).
- **Deploy, or roll back a bad deploy:** [deploy skill](.agents/skills/deploy-to-vercel/SKILL.md).
- **Check your work:** `pnpm typecheck`, `pnpm lint`, `pnpm test`. One test file: `node --import tsx --import ./ops/test-setup.ts --test <file>`. `*.replica.*` tests need a local Mongo replica, and CI never runs them.
- **Something is broken:** pick the symptom in [Operate the server](docs/operations/README.md).

## Find it fast

`pnpm routes <text>` finds a route: login guard, handler and `file:line`. The [implementation map](docs/operations/implementation-map.md) follows each workflow from route to proof. For any other rule, search `docs/knowledge/` first and then confirm it in the code: when they disagree, the code wins and the doc needs fixing.

| Question | Rule explained in | Code that decides |
| --- | --- | --- |
| How a quote form becomes a Form Lead | [form-lead](docs/knowledge/services/form-lead.md) | `src/services/leads/formLead.service.ts` |
| How a call becomes a Call Lead, and duplicates | [call qualification](docs/knowledge/services/ringcentral-call-lead-qualification.md) | `src/services/ringcentral/ringcentral-call-lead-ingest.service.ts`, `ringcentral-duplicate-guard.ts` |
| Which sheet tab a call lands on | [lead placement](docs/knowledge/lead-lifecycle/README.md) | `src/services/leads/callLeadReportingDisposition.ts` |
| Same customer, Form and Call, second Granot job | [Form and Call siblings](docs/knowledge/lead-lifecycle/form-call-siblings.md) | `src/services/leads/formCallPair.ts` |
| What we send to Granot, and what counts as accepted | [form-lead](docs/knowledge/services/form-lead.md) | `src/services/crm/formLeadPayload.ts`, `crm.service.ts` |
| How bookings get in, and what waits on whom | [booking intake](docs/knowledge/lead-lifecycle/booking-intake.md) | `src/services/bookings/` |
| Why a new booking is refused | [bookings](docs/knowledge/services/bookings.md) | `src/services/bookings/newBookingGuard.ts`, `bookingJobNumber.ts` |
| Cancellations and refunds | [cancelled-lead](docs/knowledge/services/cancelled-lead.md) | `src/services/cancellations/` |
| Differences from the Owner's workbook | [Booking Compare](docs/knowledge/services/booking-compare.md), [the workbook](docs/knowledge/lead-lifecycle/owner-booking-workbook.md) | `src/services/bookingCompare/` |
| Scheduled Granot runs | [Granot collector](docs/knowledge/services/granot-http-collector.md) | `src/services/granotHttpCollector/estimatesCron.ts` |
| One Granot action from start to finish | [Granot runbook](docs/operations/granot.md) | `src/services/granotLifecycle/processor.ts` |
| A sheet row is missing or late | [Sheet Sync runbook](docs/operations/sheet-sync.md) | `src/services/sheetSync/drainer/runSheetSyncDrain.ts` |
| Outreach calls owed, cadence and the shared Pool | [Outreach lifecycle](docs/knowledge/sales-outreach-lifecycle.md) | `src/services/salesOutreach/engine/`, `pool/policy.ts` |
| Lead cost | [Operations Registry](docs/knowledge/services/operations-registry.md) | `src/services/leads/leadCplResolution.ts` |
| Text messages to customers | [lead messaging](docs/knowledge/services/lead-messaging.md) | `src/services/leadMessaging/` |
| Who may call a route | [implementation map](docs/operations/implementation-map.md) | `src/middleware/requireApiSecret.ts` |
| When a job runs | `vercel.json` (times are UTC) | the matching `src/routes/*-cron.routes.ts` |

`pnpm okf:query --type Service` lists every service document. Rules under `.cursor/rules/` load by file path.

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
