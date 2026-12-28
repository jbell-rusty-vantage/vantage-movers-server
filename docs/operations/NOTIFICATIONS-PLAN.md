# Owner notifications plan (2026-12-11)

Goal: the developer hears about what matters across MongoDB, Google Cloud, the main server, the operations server and the websites. It costs $0 and doesn't flood the inbox. Lead-campaign Twilio is never used for developer alerts.

## Where things stand

| Piece | State |
|---|---|
| GCS full-database backup (`vantage-mongodb-backup`) | **Retired and deleted 2026-12-11** after an Atlas snapshot restored in Docker: 119/119 collections, identical indexes, counts match. See [mongodb-backup.md](../knowledge/services/mongodb-backup.md). |
| GCS backup alert policies (2) | Deleted 2026-12-11, along with their email channel. |
| GCS document retirement (Granot history, Sales Intelligence, receipts) | Healthy. Newest `history/` objects were written 2026-12-11 21:02 UTC. These run as Vercel crons in this server and **are not being turned off**. |
| 5xx alerter `vantage-critical-alerts` (Vercel project) | Live since 2026-11-30. Log drain `drn_yCO51CG92Ux9P2cm` sends production 5xx from Main API, Operations API, Main website, Partner websites and Admin. It coalesces to 1 alert per service per 15 min, then **SMS via the lead-campaign Twilio number**. Source: `D:\dev\vantage\vantage-critical-alerts` → [GitHub](https://github.com/jbell-rusty-vantage/vantage-critical-alerts) (private). The **Gmail version is committed but not deployed yet**; the deployed version still sends SMS. |
| SendGrid | Env vars exist in Vercel, used for Admin invites. SendGrid retired free plans in May 2025, so don't build alerts on it. |
| Google Workspace | `vantagehomemovers.com` MX = Google → the Gmail API is available at no extra cost (Workspace sending limit ~2,000/day). |

## Channel: Gmail API (free)

- Send from a Workspace mailbox (e.g. `alerts@` alias or the owner's own) using the dedicated service account `vantage-alerts-mailer@vantage-sheets-496816.iam.gserviceaccount.com` (client ID `114348352831794757778`, no GCP roles) with **domain-wide delegation, scope `gmail.send` only**. A Workspace admin grants it once in Admin console → Security → Access and data control → API controls → Domain-wide delegation. Its key lives only in Vercel (`ALERT_GMAIL_SA_PRIVATE_KEY`, sensitive). It sends as and to `jbell@vantagehomemovers.com` (`ALERT_EMAIL_FROM` / `ALERT_EMAIL_TO`).
- Phone pings: a Gmail filter on `subject:"[Vantage"` labels and stars the mail. The Gmail mobile app notifies for that label. No SMS needed.
- After the Gmail cutover, rotate the drain's bearer secret and remove the Twilio variables from the project.

## What notifies, and how loud

**Immediate email, coalesced: at most 1 per service per 15 min** ("recovered" emails come from UptimeRobot)
1. 5xx on **Main API** or **Operations API**. This already flows through the drain; only the transport changes.
2. A server or site is **down**: an external uptime check fails twice in a row. Use UptimeRobot free: 50 monitors, 5-minute checks, email. It's external, so it still works when Vercel is down.
3. **MongoDB Atlas** critical: cluster/host down, backup failed, disk > 90%, connections near the limit. Set these with Atlas's built-in alerts (free, email) in the Atlas UI, because Atlas MCP/API access is off for the org.
4. **Lead intake broken**: form-lead or call-lead submit path returning 5xx. Its own stream on the Main API, subject tagged `LEADS`.
5. **A scheduled job fails** (any `/api/cron/*` route answering 5xx, which includes every document retirement cron): one email per job per 6 hours while it keeps failing, subject tagged `JOB`.
6. **A website lead did not reach Granot** (added December 28, 2026). The intake answers success, so no 5xx fires. `vantage-critical-alerts` asks the Main API every five minutes and emails each stuck lead once, grouped by 15 minutes, subject tagged `LEADS`. See [form-lead.md](../knowledge/services/form-lead.md#delivery-and-recovery).

**One daily digest email (morning), only if something is non-green**
- 5xx counts for the websites and Admin (these are lower priority than the servers).
- **Document retirement health**, per retirement cron. Failures already alert through #5; the digest catches the silent cases: no recent successful run, and backlog not shrinking. Covers `granot-storage-retention`, `sales-intelligence-job-retirement`, `ringcentral-receipt-retirement`, `daily-operations-event-retirement`, `entity-change-retirement`, `command-execution-retirement`.
- Other cron staleness (sheet-sync drain, lead-messaging drain, Granot heartbeat).
- Google Cloud: any Cloud Run job failure (one log-based alert, should one ever exist again).

**Not worth a notification**: 4xx, bot traffic, client-side JS noise, single transient errors that self-recover within the window. If website JS errors ever matter, add Sentry's free Developer plan (≈5k errors/month, groups errors into issues) to the main site only.

## Order of work

1. **Prove Atlas backups restore**: download a snapshot → run it in Docker `mongo` → compare collection counts against live `vantagemovers`. Needs Docker Desktop running and Atlas access (`winget install MongoDB.MongoDBAtlasCLI`, then `atlas auth login`).
2. **Finish retiring the GCS backup**, only after step 1 passes: delete the scheduler, the job, the 2 alert policies and the email channel, plus secret `vantage-production-mongo-uri` (holds a dead credential) and its container image. Keep bucket `vantage-mongodb-backups-496816`, because it holds the retirement archives.
3. **Gmail sender**: Workspace admin grants `gmail.send` delegation to client ID `114348352831794757778`. *Service account, key and Vercel variables are done.*
4. **Deploy `vantage-critical-alerts`** (Gmail, LEADS and JOB streams are coded, tested and pushed), send a test alert, then rotate the drain secret and remove the Twilio variables.
5. **Retirement and cron health digest** in this server (one daily cron, reads each cron's recorded last-success).
6. **UptimeRobot** monitors for both APIs' health endpoints, the main site and one partner quote page.
7. **Atlas alerts** configured in the Atlas UI.
