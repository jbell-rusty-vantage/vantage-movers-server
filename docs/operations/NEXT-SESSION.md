# What to work on next

Last updated December 31, 2026. Keep this to one page: replace it at the end of a session. [How things work now](../knowledge/lead-lifecycle/README.md#how-it-works-now) is not repeated here.

## Next, in order

1. **Outreach queue CPU.** It is the largest avoidable cost: every read of `/api/v1/admin/sales-outreach/queue` rechecks the whole shared Pool. Start in `src/services/salesOutreach/reads/queue.ts` and `pool/policy.ts` (`poolDutyWindow`). Work the day window out once per read, and look restrictions up by number. Do not cache Pool permission between requests.
2. **Job recovery cron.** `src/services/numberActivity/webhookRecovery.ts` opens one transaction per receipt every minute only to confirm that its job exists. Check a page in one read.
3. **Outreach live stream.** On December 23, 29 and 30, 2026 the server slowed for minutes whenever five or more Desks were open on one instance, because their live streams held all five shared database connections. MongoDB itself was not slow, and a bigger cluster would not have helped. Streams have had their own connections since the evening of December 30. **Still to prove:** with five or more Desks open, check in Vercel that `/api/webhooks/ringcentral` stays under a second.
4. **Run the replica tests somewhere automatic.** CI skips every `*.replica.test.ts` and `ops/**/*.replica.ts`. `ops/sales-outreach/contact-events.replica.ts` already fails, because its last step assumes a date before December 15, 2026.

Refactoring is not on this list: jbell asked for recommendations only on December 29, 2026.

## Package versions to leave alone for now

- **Mongoose is pinned to exactly 9.13.6.** From 9.14 it needs a newer MongoDB driver than ours. Raise both together, or two copies of the driver get installed.
- **Zod stays at 4.4.3.** Version 4.6 counts text length differently and accepts a call record that `callLeadAdmission.test.ts` requires us to refuse. Settle that test before upgrading.
- After the December 30 upgrade, `pnpm audit --prod` shows no critical warnings and five high ones: Zod, and `parse5` and `domutils`, which come with `cheerio`.

## Small items still open

- `RINGCENTRAL_GRANOT_ADOPTION_ENABLED` does nothing any more. Delete it from Vercel.
- `csi_job_due` is still declared in `src/models/salesIntelligence/infrastructure.ts`. It was hidden on November 22 and was to be dropped after November 29.
- Something sends `POST /api/v1/create-form-test` about five bad requests a week. Find it before removing the route.
- The `best_relocation_sheet` import option in the form, booking and cancellation services: nothing sends it. Remove it in a quiet week, because it runs through the live form path.
- The repository lists expiry rules for Daily Operations events and Domain Command history (`ops/cloud/bucket-lifecycle.json`) that the live bucket does not have.
- About 247,000 older Granot archive objects (1.75 GB) that no database row names: [proposal](VALIDATED-RETIREMENT-PROPOSALS-2026-11-23.md#6-the-247661-unreferenced-older-granot-objects-175-gb-gcs).
- Monitoring never set up: an outside uptime check on both APIs and the websites, and Atlas's own alerts.
- [Lead rules the Owner has not settled](../knowledge/lead-lifecycle/open-questions.md).
