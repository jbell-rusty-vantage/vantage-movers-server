---
type: Service
title: MongoDB backup
description: Daily logical mongodump of vantagemovers to an immutable GCS archive in the vantage-sheets GCP project.
tags: [mongodb-backup, operations]
status: draft
stale_after: 2026-10-01
resource: ops/cloud/mongodb-backup/backup.mjs
applies_to:
  - ops/cloud/mongodb-backup/backup.mjs
  - ops/cloud/mongodb-backup/backup.test.mjs
  - ops/cloud/mongodb-backup/Dockerfile
  - ops/cloud/mongodb-backup/lifecycle.json
owners: [team:main-server]
sources:
  - id: primary
    resource: ops/cloud/mongodb-backup/backup.mjs
  - id: glossary
    resource: ../CONTEXT.md
    title: Platform glossary
  - id: adr-0001
    resource: ../docs/adr/0001-mongodb-system-of-record.md
  - id: playbook
    resource: docs/mongodb-backup-automation/README.md
    title: Operator playbook
  - id: deployment-record
    resource: docs/mongodb-backup-automation/deployment-record.md
generated:
  by: process:docs-keeper
  at: 2026-09-01T18:40:00Z
---
**Platform glossary:** [`../../../../CONTEXT.md`](../../../../CONTEXT.md)  
**ADRs:** [`../../../../docs/adr/`](../../../../docs/adr/) — [0001 Mongo SoR](../../../../docs/adr/0001-mongodb-system-of-record.md)  
**Primary code:** `ops/cloud/mongodb-backup/backup.mjs`  
**Domain terms used:** [System of Record](../../../../CONTEXT.md)  
**Operator playbook:** [`../../mongodb-backup-automation/README.md`](../../mongodb-backup-automation/README.md)  
**Related rule:** [`mongodb-backup.mdc`](../../../.cursor/rules/mongodb-backup.mdc)

# MongoDB backup

> **Status 2026-12-11: retired and paused.** The Owner retired full-database backups to GCS in favor of MongoDB Atlas's own backups. The schedule had kept firing: the job last succeeded 2026-11-19, and every run from 2026-11-20 failed in under a second with `mongodump failed with exit 1: no output`. **Cause:** Atlas rejects the job's database user `jbell_db_user` with `AuthenticationFailed`. Secret `vantage-production-mongo-uri` version 1 dates from 2026-09-01 and was never updated after that user changed in Atlas. (The 2026-11-10 to 11-18 failures were a separate out-of-memory problem: [BACKUP-OOM-DIAGNOSIS](../../capacity-review-2026-11-16/BACKUP-OOM-DIAGNOSIS-2026-11-17.md).) **Action:** Cloud Scheduler `vantage-mongodb-backup-daily` is paused. The job, bucket, secret and alert policies are unchanged, and no `daily/` archives remain, because the 8-day lifecycle expired them. To resume, put a working URI in a new secret version, point the job at it, then run `gcloud scheduler jobs resume vantage-mongodb-backup-daily --location=us-east1`. To finish retiring, delete the scheduler, the job and the two `vantage-mongodb-backup …` alert policies.


> **Status 2026-12-11 (later): retired and deleted.** Atlas Cloud Backup replaces this job. `vantagecluster` is M10 with backup enabled and hourly + daily snapshots. **Restore proof:** the 2026-12-11 20:52 UTC daily snapshot (`6b1c61dc9fbe7a301b4a4f76`) was downloaded with `atlas backups restores start download` and booted as a standalone `mongo:8.0` in Docker. Results against live `vantagemovers`:
> - 119/119 collections present, all with identical index sets.
> - 2,204,658 documents in the snapshot vs 2,206,328 live. The difference is writes made after the snapshot.
> - 290/299 of the newest snapshot documents are still live. The 9 others were deleted afterwards on purpose: Granot end-of-life retirement, a used webhook receipt, and TTL rate-limit and quota buckets.
>
> **Deleted:** the Cloud Scheduler job, the Cloud Run job, the 2 Cloud Monitoring alert policies and their email channel. The bucket `gs://vantage-mongodb-backups-496816` stays, because it holds document-retirement archives (`history/`, `service-retirement/`). To restore, use Atlas: Backup → Restore or Download, or `atlas backups restores start`. Never restore into production.

**Role:** Protect the production [System of Record](../../../../CONTEXT.md) (`vantagemovers`) with a daily logical `mongodump`. Archives live in **Google Cloud Storage** in project `vantage-sheets-496816`. This is not AWS S3, not Vercel Blob, and not the existing Sheets bucket `gs://vantage-sheets-496816/`.

Atlas may run on AWS. That is MongoDB Atlas hosting. Backup objects are `gs://vantage-mongodb-backups-496816/...`.

This job does not run inside the Express API. Vercel write paths are unchanged.

## Trigger

| Path | What happens |
|---|---|
| Cloud Scheduler `vantage-mongodb-backup-daily` | `15 2 * * *` `America/New_York` → Cloud Run Job `vantage-mongodb-backup` |
| Manual `gcloud run jobs execute` or `gcloud scheduler jobs run` | Same job, new timestamped objects |
| Sunday in `America/New_York` | After daily verify, server-side copy to `weekly/` |

## Invariants

- Database name must be `vantagemovers`. Any other name refuses to run.
- URI is injected from Secret Manager `vantage-production-mongo-uri`. Never a Cloud Run plain-text env, build arg, or argv.
- Upload uses `ifGenerationMatch: 0`. Name collision fails; it does not overwrite.
- Success manifest is written only after dump, upload, metadata verify, and any required weekly copy succeed.
- The runtime identity cannot delete objects. GCS lifecycle expires `daily/` and `manifests/` at 8 days and `weekly/` at 29 days. Soft delete is 7 days.
- No `latest.archive.gz`. Newest verified daily archive is the lexicographically greatest object under `backups/mongodb/vantagemovers/daily/`, confirmed by the matching `*.success.json`.
- Restore never targets production and never uses `--drop` against `vantagemovers`. Remap to an isolated database.

## Object layout

```text
gs://vantage-mongodb-backups-496816/backups/mongodb/vantagemovers/
  daily/schema-v1/YYYY/MM/DD/vantagemovers-<UTC>-tools-100.17.0.archive.gz
  weekly/schema-v1/<ISO-year>/<ISO-week>/...
  manifests/schema-v1/YYYY/MM/DD/vantagemovers-<UTC>.success.json
```

Daily path dates are UTC. Weekly classification uses `America/New_York`.

## Interact

Project `vantage-sheets-496816`, region `us-east1`. Commands are in the [playbook](../../mongodb-backup-automation/README.md). Short form:

1. List daily archives: `gcloud storage ls --long --recursive gs://vantage-mongodb-backups-496816/backups/mongodb/vantagemovers/daily/`
2. List executions: `gcloud run jobs executions list --job=vantage-mongodb-backup --region=us-east1`
3. Run now: `gcloud scheduler jobs run vantage-mongodb-backup-daily --location=us-east1`
4. Restore drill: download one generation, check SHA-256 against the manifest, `mongorestore --gzip --nsFrom='vantagemovers.*' --nsTo='restore_probe.*'` into a disposable MongoDB.

Local package tests: `cd ops/cloud/mongodb-backup && npm test` (fakes only).

## Not this service

- Application Mongo writes, Sheet Sync, Reporting, or Granot lifecycle
- `testvantagemovers` dumps. The historical database `vantagemovershistorical` no longer exists: the server/admin slimming purge dropped it on 2026-10-04 after its own verified backup ([DATA-AND-STORAGE.md](../../server-admin-slimming/DATA-AND-STORAGE.md), [LEDGER.md](../../server-admin-slimming/LEDGER.md) Cutover). // pragma: allowlist secret
- Widening the Atlas IP allowlist or adding VPC/NAT (owner approval; changes cost)
