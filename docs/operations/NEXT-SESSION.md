# What to work on next

Last checked against the code on December 29, 2026. Keep this to one page: replace it at the end of a session, and move history to a dated record.

## State

- The November storage and retirement program is finished. Its record is [NEXT-SESSION-RECORD-2026-11.md](NEXT-SESSION-RECORD-2026-11.md).
- December work was bookings, Booking Compare, sales to finalize, then speed and cleanup.
- Granot's own webhooks have sent nothing since December 21. New bookings reach us through the Owner's workbook, the scheduled Granot runs and the browser extension.

## Next, in order

1. **Outreach queue CPU.** It is the largest avoidable cost: every read of `/api/v1/admin/sales-outreach/queue` rechecks the whole shared Pool. Start in `src/services/salesOutreach/reads/queue.ts` and `pool/policy.ts` (`poolDutyWindow`). Work the day window out once per read, and look restrictions up by number. Do not cache Pool permission between requests.
2. **Job recovery cron.** `src/services/numberActivity/webhookRecovery.ts` opens one transaction per receipt every minute only to confirm that its job exists. Check a page in one read.
3. **Outreach live stream.** Measure one idle stream before changing `src/services/salesOutreach/live/stream.ts`.
4. **Keep splitting `src/routes/v1.routes.ts`.** Move one group at a time and compare `pnpm --silent routes --compare` before and after.
5. **Run the replica tests somewhere automatic.** CI skips every `*.replica.test.ts` and `ops/**/*.replica.ts`. `ops/sales-outreach/contact-events.replica.ts` already fails, because its last step assumes a date before December 15, 2026.

## Small items still open

- `csi_job_due` is still declared in `src/models/salesIntelligence/infrastructure.ts`. It was hidden on November 22 and was to be dropped after November 29.
- Something sends `POST /api/v1/create-form-test` about five bad requests a week. Find it before removing the route.

## Decided on December 29, 2026 (jbell)

- Granot booking webhooks are stored in Cloud Storage only. `lead_created` and `priority_updated` stay ready in case Granot turns its webhooks on again.
- Release cases, adoption of Granot-created Calls, the October purge tool, the Best Relocation tools and the Google Cloud backup tool are retired.
- The API sends security headers.
- Still in the code on purpose: the `best_relocation_sheet` import option in the form, booking and cancellation services. Nothing sends it. Remove it in a quiet week, because it runs through the live form path.
