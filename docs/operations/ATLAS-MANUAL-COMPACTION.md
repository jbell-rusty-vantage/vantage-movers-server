# Atlas compaction: a manual go/no-go decision

Archive retirement reduces live BSON. WiredTiger can reuse much of that space without maintenance. Google Cloud Storage object expiration does not free Atlas space. Neither a release nor a read-only assessment authorizes compacting an Atlas member.

## When to bring the decision to the Owner

Gather a fresh report per member and namespace: Atlas disk used, allocated capacity, `collStats` reusable data and index bytes where available, workload/latency, replication lag, and oplog window. Compare with a second representative sample and recent growth. Use `compact` dry run where supported as an additional estimate, not a guarantee: it materially underestimated reclaim in the November 20 trial.

- **Worth the maintenance:** about **200 MB or more of plausible reclaim per targeted member**, the November 23 Vantage threshold, and a clear benefit to disk headroom. Smaller amounts, a logical BSON reduction, or cloud archive bytes alone are not triggers. Escalate a forecast capacity incident through Atlas capacity management rather than treating compaction as an emergency fix.
- **Recoverable:** identify an in-policy, currently available Atlas snapshot or point-in-time recovery point. Retain evidence of a recent successful isolated restore that exercises this recovery path and recover representative newly retired records by original ID from their pinned archive. Correlate a logical-backup execution and manifest if relying on it. A green cron, stale restore test, or unidentified GCS file is not recovery evidence.
- **Operationally quiet:** all replica members healthy, no election, maintenance or scaling underway, replication lag below 30 seconds and stable, and the oplog window sufficient for the approved recovery objective. Keep ample free disk for compaction itself. Pick a staffed low-traffic window that does not overlap a backup, deployment, bulk TTL/delete, archive apply, or known Granot/Sheet Sync drain. Record baselines and explicit stop thresholds for replica lag, API latency/errors, disk headroom and critical queue backlog.
- **Explicit approval:** show the exact cluster, member/namespace list, estimated reclaim per member, maintenance window, recovery proof, thresholds and any planned failover. Approval is for that scope and window, not a reusable authorization or a cron.

## If approved

Validate the installed MongoDB version, Atlas tier support, exact target and operator tooling before the window. The historical compact driver was untracked; a fresh clone must not assume it exists. Use a tightly scoped, time-limited operator, not the app user.

Start with one secondary and one bounded namespace group. Recheck API health, worker queues, replica roles and lag, disk, and the oplog window before continuing. Stop the sequence if a gate changes or the first member does not show worthwhile filesystem reclaim; leave the primary untouched. If the primary needs work, use only the separately approved Atlas failover window, wait for healthy roles and steady traffic, then work on the former primary as a secondary. Do not force compact on the active primary. Do not include the oplog by default; it needs its own measured benefit and approval. Remove the temporary access and record before/after physical storage, logical storage, service checks and any deferred members. A physical reduction is not a billing reduction.

References: [November 20 member trial](https://github.com/jbell-rusty-vantage/vantage-movers-server/blob/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs/operations/INDEX-READ-BASELINE-2026-11-19.md#november-20-actions-owner-approved), [November 23 measured results](https://github.com/jbell-rusty-vantage/vantage-movers-server/blob/acc9c448a59e37a601e5051f9d5cccf9630f9a0b/docs/operations/VALIDATED-RETIREMENT-RELEASE-2026-11-23.md#compaction-owner-decision-4-nov-23-evening), [MongoDB compact command](https://www.mongodb.com/docs/manual/reference/command/compact/).
