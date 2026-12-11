---
type: Playbook
title: MongoDB backup operator playbook
description: How to list, trigger, inspect, and restore-drill vantageovers backups in the vantage-sheets GCP project.
tags: [mongodb-backup, operations]
status: draft
stale_after: 2026-10-01
resource: docs/knowledge/services/mongodb-backup.md
applies_to:
  - docs/knowledge/services/mongodb-backup.md
  - ops/cloud/mongodb-backup/backup.mjs
owners: [team:main-server]
sources:
  - id: service
    resource: docs/knowledge/services/mongodb-backup.md
  - id: deployment-record
    resource: docs/mongodb-backup-automation/deployment-record.md
generated:
  by: process:docs-keeper
  at: 2026-09-01T18:40:00Z
---

# MongoDB backup — operator playbook

> **Status 2026-12-11: retired and paused.** The Owner retired full-database backups to GCS in favor of MongoDB Atlas's own backups. The schedule had kept firing: the job last succeeded 2026-11-19, and every run from 2026-11-20 failed in under a second with `mongodump failed with exit 1: no output`. **Cause:** Atlas rejects the job's database user `jbell_db_user` with `AuthenticationFailed`. Secret `vantage-production-mongo-uri` version 1 dates from 2026-09-01 and was never updated after that user changed in Atlas. (The 2026-11-10 to 11-18 failures were a separate out-of-memory problem: [BACKUP-OOM-DIAGNOSIS](../capacity-review-2026-11-16/BACKUP-OOM-DIAGNOSIS-2026-11-17.md).) **Action:** Cloud Scheduler `vantage-mongodb-backup-daily` is paused. The job, bucket, secret and alert policies are unchanged, and no `daily/` archives remain, because the 8-day lifecycle expired them. To resume, put a working URI in a new secret version, point the job at it, then run `gcloud scheduler jobs resume vantage-mongodb-backup-daily --location=us-east1`. To finish retiring, delete the scheduler, the job and the two `vantage-mongodb-backup …` alert policies.


> **Status 2026-12-11 (later): retired and deleted.** Atlas Cloud Backup replaces this job. `vantagecluster` is M10 with backup enabled and hourly + daily snapshots. **Restore proof:** the 2026-12-11 20:52 UTC daily snapshot (`6b1c61dc9fbe7a301b4a4f76`) was downloaded with `atlas backups restores start download` and booted as a standalone `mongo:8.0` in Docker. Results against live `vantagemovers`:
> - 119/119 collections present, all with identical index sets.
> - 2,204,658 documents in the snapshot vs 2,206,328 live. The difference is writes made after the snapshot.
> - 290/299 of the newest snapshot documents are still live. The 9 others were deleted afterwards on purpose: Granot end-of-life retirement, a used webhook receipt, and TTL rate-limit and quota buckets.
>
> **Deleted:** the Cloud Scheduler job, the Cloud Run job, the 2 Cloud Monitoring alert policies and their email channel. The bucket `gs://vantage-mongodb-backups-496816` stays, because it holds document-retirement archives (`history/`, `service-retirement/`). To restore, use Atlas: Backup → Restore or Download, or `atlas backups restores start`. Never restore into production.

Invariants live in [`docs/knowledge/services/mongodb-backup.md`](../knowledge/services/mongodb-backup.md). First-deploy evidence lives in [`deployment-record.md`](./deployment-record.md). The implementation plan is historical: [`cloud-run-job-implementation-plan.md`](./cloud-run-job-implementation-plan.md).

**Storage is Google Cloud Storage** in project `vantage-sheets-496816`. Prefix `gs://`. This is not an AWS S3 bucket and does not use a personal AWS account.

| Constant | Value |
|---|---|
| Project | `vantage-sheets-496816` |
| Region | `us-east1` |
| Bucket | `gs://vantage-mongodb-backups-496816` |
| Job | `vantage-mongodb-backup` |
| Scheduler | `vantage-mongodb-backup-daily` (`15 2 * * *` `America/New_York`) |
| Secret | `vantage-production-mongo-uri` (do not print the payload) |

```bash
PROJECT=vantage-sheets-496816
REGION=us-east1
```

## Find the newest verified backup

```bash
gcloud storage ls --long --recursive \
  gs://vantage-mongodb-backups-496816/backups/mongodb/vantagemovers/daily/
```

Newest daily restore point = lexicographically greatest timestamped object. Confirm with the matching `*.success.json` under `.../manifests/`.

```bash
gcloud storage objects describe \
  "gs://vantage-mongodb-backups-496816/<exact-object-name>" \
  --format=json
```

Custom fields include `sha256`, `size_bytes`, `database`, `retention_class`, and `execution_id`.

## See whether it ran

```bash
gcloud run jobs executions list \
  --job=vantage-mongodb-backup \
  --region="$REGION" \
  --project="$PROJECT"

gcloud scheduler jobs describe vantage-mongodb-backup-daily \
  --location="$REGION" \
  --project="$PROJECT"
```

Structured logs use events `backup.started`, `dump.completed`, `upload.completed`, `verification.completed`, `weekly_copy.completed`, `backup.succeeded`, `backup.failed`. They must not contain the Mongo URI.

## Run a backup now

```bash
gcloud scheduler jobs run vantage-mongodb-backup-daily \
  --location="$REGION" \
  --project="$PROJECT"
```

Or `gcloud run jobs execute vantage-mongodb-backup --region="$REGION" --project="$PROJECT" --wait`.

A new run must create a new timestamped archive. It must not replace an older object.

## Restore drill (isolated only)

Never restore into Atlas `vantagemovers`. Never `--drop` against production.

1. Copy one object generation locally.
2. Compare SHA-256 to the object custom metadata / success manifest.
3. Restore with Database Tools `100.17.0` into a disposable MongoDB:

```bash
mongorestore \
  --archive=./restore.archive.gz \
  --gzip \
  --nsFrom='vantagemovers.*' \
  --nsTo='restore_probe.*'
```

4. Compare collection count and a few count-only aggregates. Delete the local archive and probe data afterward.

## Pause or roll back the schedule

```bash
gcloud scheduler jobs pause vantage-mongodb-backup-daily \
  --location="$REGION" \
  --project="$PROJECT"
```

Existing GCS objects stay until lifecycle expires them. Pausing does not delete backups.

## Alerts

- `vantage-mongodb-backup execution failed`
- `vantage-mongodb-backup freshness missing` (23h30m absence; Monitoring maximum)

Notification channel: project-owner email on `vantage-sheets-496816`. Do not put secret values in alert text.

## Local job package

```bash
cd ops/cloud/mongodb-backup
npm test
```

Fakes only. Do not point local `npm start` at production unless you intend a real dump and have ADC for the dedicated bucket.
