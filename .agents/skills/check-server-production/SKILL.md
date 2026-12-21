---
name: check-server-production
description: Check recent vantage-movers-server production activity on Vercel and verify whether a specific release or workflow is behaving as expected.
---

# Check server production activity

Run from the server repo. Vercel runtime logs use the signed-in Vercel account. `VANTAGE_API_SECRET` is for protected application routes and is unnecessary for this check.

1. Resolve the live alias with `vercel inspect https://vantage-movers-main-server.vercel.app --json`. Confirm the project name, production target, ready state and alias. Compare with `gh run list --workflow vercel-main-server-production.yml --limit 5 --json headSha,conclusion,url,createdAt`. If release identity matters, match the deployed URL from the successful run to the alias deployment.
2. Find the relevant route and structured log event names in the server source. Use the live deployment ID and a bounded UTC window. For Sheet Sync, use the following query with the installed CLI or consult `vercel logs --help` for its syntax.

   ```powershell
   $live = vercel inspect https://vantage-movers-main-server.vercel.app --json | ConvertFrom-Json
   vercel logs --deployment $live.id --environment production --since 1h --query 'sheet_sync.drain.run_summary' --limit 10000 --json
   ```

3. Read JSONL records of type `log` and parse `data.message` for application events. Check the final summary for pagination and excluded intervals. Follow cursors or narrow the window when needed. For Sheet Sync, deduplicate by `runId` and total `claimed`, `synced`, `failed` and `deferred`. Search the same window for worker failures and warnings, including runs that never emitted a summary. For request health, use the `requests` source and HTTP status filters.
4. Match the evidence to the question. Worker counters cover multiple resources. For a Master Leads cell rule, sample post-release syncs in MongoDB, read the matching sheet cells, and verify the Mongo ID at each recorded row number. Compare current priority and stored value, then recheck any discrepancy after the next ordinary sync if the source changed more recently. Keep production checks read-only and report aggregate results without lead details or credentials.
5. Report the deployment, time window, observed work, errors and any gaps, including tabs with no recent examples. Distinguish verified cell values from delivery counts.

## Production log checks across Vantage

Use Pino runtime events for application outcomes and Vercel request records for HTTP status. The main API uses `src/logger.ts` and `src/middleware/httpLogger.ts`. A signed-in Vercel CLI with team log access is sufficient. Select the exact team `vantage-4d3db9ef` and project explicitly so checks also work from sibling repositories.

Run [Measure-VantageRequests.ps1](scripts/Measure-VantageRequests.ps1) from this skill directory. It returns status counts and Vercel's coverage metadata. For example:

```powershell
./scripts/Measure-VantageRequests.ps1 -Project vantage-movers-main-server -Since 24h -Query 'httpStatus >= 500 OR httpStatus:401 OR httpStatus:403 OR httpStatus:429'
./scripts/Measure-VantageRequests.ps1 -Project vantage-movers-main-server -Since 24h -Query 'requestMethod:POST AND requestPath:"/api/v1/form-leads"'
```

For incident comparisons, use the same absolute UTC start and end for each query. If `hasMore` is true, split the time range or page the CLI directly. Report excluded intervals or a failed query as gaps. Verify the Production alias and source revision when interpreting a rollout. Use a deployment filter for release-specific evidence and a project-wide window for fleet totals.

| Project | Production evidence |
| --- | --- |
| `vantage-movers-main-server` | Count form intake 201s and the three Granot webhook POSTs separately. Inspect queue consumer errors and downstream Pino events before stating processing completed. |
| `vantage-admin` | Signed proxy reads, including `/api/site-preview-cms/admin`. That route targets the isolated Preview API even on Production Admin. |
| `vantage-movers-clients`, `vantage-movers-clients-main-site` | Website `POST /api/quote` responses. Successful lead capture needs a receipt or application outcome. |
| `vantage-movers-mcp` | POSTs to `/api/mcp` and `/api/manager-mcp`. Confirm an upstream read for end-to-end authentication. |
| `vantage-operations-server` | `GET /api/v1/health/ready` uses the independent Operations credential. |
| Browser extension | Use the main API's extension auth routes for server-side evidence. Installed version and client-side behavior require separate evidence. |

For a 5xx, locate its Vercel request ID in the request source and filter runtime logs by `requestId:"<id>"` in the same window. Parse Pino JSON inside `data.message` when present. Platform errors can be plain text. Report the static route, timestamps, safe error classes and relevant outcome counts. Keep raw messages, headers, dynamic identifiers and customer data out of the report. Zero traffic on an endpoint leaves that caller unverified.
