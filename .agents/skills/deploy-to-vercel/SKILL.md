---
name: deploy-to-vercel
description: How the Vantage main server is previewed, deployed to production and rolled back. Use for any deploy, release, preview, "push this live" or rollback request.
---

# Deploy the main server

GitHub Actions builds and deploys. **Vercel does not build on a push**: `vercel.json` sets `git.deploymentEnabled: false`. Do not run `vercel deploy` by hand.

| Want | Do | Workflow |
| --- | --- | --- |
| Preview | Open a pull request | `.github/workflows/vercel-main-server-preview.yml` |
| Production | Merge to `main`, with the Owner's approval | `.github/workflows/vercel-main-server-production.yml` |

- The preview is skipped for `cursor/*` branches unless the PR has the label `vercel-preview`, and for any PR with the label `skip-preview`.
- Both workflows bundle the functions (`ops/bundle-functions.mjs`), run `vercel build`, start all seven packaged functions (`ops/verify-granot-retention-build.cjs`) and then deploy.
- **When not to merge:** full Granot runs start at 8 AM, 11 AM, 2 PM, 5 PM and 8 PM New York. Avoid merging while one is running.

## After a production deploy

1. `GET /health` answers 200 and `GET /db` reports `ok: true`.
2. No new kind of runtime error in Vercel in the first 15 minutes.
3. Crons, queues and `/api/webhooks/ringcentral` still answer 200.
4. The next full Granot run finishes.

## If a deploy breaks production

**Roll back first, then investigate.**

1. In Vercel, open the project and use **Instant Rollback** on the previous production deployment. From a terminal: `vercel ls --prod` to find it, then `vercel rollback <deployment-url>`. Neither one rebuilds.
2. Check `/health`, `/db` and the thing that broke.
3. Revert the pull request on `main`.
4. **Go live again with `vercel promote <deployment>`.** After a rollback, Vercel stops putting new production deployments on the live address until one is promoted. Merges look successful and change nothing until then.

A rollback also restores the older deployment's cron times. It does not undo environment variables, database changes or messages already sent.
