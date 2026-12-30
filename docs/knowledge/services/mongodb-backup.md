---
type: Service
title: MongoDB backup
description: MongoDB Atlas backs up vantagemovers. The old Google Cloud backup job is retired and its code is gone.
tags: [mongodb-backup, operations]
status: draft
stale_after: 2026-10-01
resource: ops/cloud/bucket-lifecycle.json
applies_to:
  - ops/cloud/bucket-lifecycle.json
owners: [team:main-server]
sources:
  - id: primary
    resource: ops/cloud/bucket-lifecycle.json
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
# MongoDB backup

**MongoDB Atlas backs up the database.** `vantagecluster` (M10) takes hourly and daily snapshots.

**Restore was proven on December 11, 2026.** The daily snapshot from 20:52 UTC was downloaded and started as a standalone `mongo:8.0` in Docker:

- All 119 collections were present with identical indexes.
- It held 2,204,658 documents against 2,206,328 live. The difference was writes made after the snapshot.

**To restore:** in Atlas, Backup, then Restore or Download, or `atlas backups restores start`. Restore into a separate cluster or a local Docker database. Never restore over production.

**The old job is gone.** A Cloud Run job used to copy the database to Google Cloud every night. The Owner replaced it with Atlas. The job, its schedule and its alerts were deleted on December 11, and its code on December 29, 2026. The code is in git history under `ops/cloud/mongodb-backup/`, and the [deployment record](../../mongodb-backup-automation/deployment-record.md) is kept.

**The bucket stays.** `gs://vantage-mongodb-backups-496816` now holds only archives of retired documents and Granot booking webhooks: [Cloud Storage](./cloud-storage.md). Its expiry rules are recorded in [`bucket-lifecycle.json`](../../../ops/cloud/bucket-lifecycle.json). That file is a record, not a deploy step: compare it with the live bucket before relying on it.
