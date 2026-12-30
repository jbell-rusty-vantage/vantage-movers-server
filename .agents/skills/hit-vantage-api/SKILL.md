---
name: hit-vantage-api
description: Make authenticated Vantage main API reads on the loopback replica, isolated website Preview, or Production. Use when an operator asks to hit the Vantage server or verify a rotated API credential.
---

# Hit the Vantage API

Run from the `vantage-movers-server` repository. A local caller can reach three different databases. Choose the destination the operator requested.

| Destination | Command and credential |
| --- | --- |
| Loopback replica | Start `pnpm dev`, then run `pnpm api:read local` in a second terminal. The client verifies the replica and API identity and sends the launcher's synthetic credential. |
| Isolated website Preview | Inject the Preview vault item into `VANTAGE_API_SECRET`, its protection bypass into `VANTAGE_API_PROTECTION_BYPASS`, and set `VANTAGE_API_BASE_URL=https://vantage-sites-preview-api.vercel.app`. Run `pnpm api:read preview`. |
| Production main API | Inject the Production vault item into `VANTAGE_API_SECRET` and set `VANTAGE_API_BASE_URL=https://vantage-movers-main-server.vercel.app`. Run `pnpm api:read production`. |

The default read is `GET /api/v1/testimonials?limit=1`. Supply another relative v1 path as the final argument when appropriate. Use a fresh shell for each hosted destination and close it after the read. Keep credential values out of command arguments, chat and source. Report status and the minimum requested fields.

## Find a route

`pnpm routes <text>` prints the current routes from `src/routes`. Trust it over any list in a document.

## What a route needs

- `/`, `/health`, `/db`, `/api/v1/extension/auth/*` and the Google Drive OAuth callback need no secret.
- Every other `/api/v1` route needs the `x-api-secret` header. A missing secret returns 401.
- Owner-only routes also need the six signed `x-vantage-admin-*` headers that the Admin proxy adds (`src/services/operationsRegistry/trustedActorCanonical.ts`). Without them they return 403. Use the Admin for those.
- `POST /api/v1/employee-booking-submissions` also needs `x-public-client-key-hash`.
- Cron routes use `CRON_SECRET`, and Granot webhooks have their own secret.

This skill is for reads. A Production write needs the person's explicit approval. Local startup and replica recovery are in [CLOUD_AGENTS.md](../../../CLOUD_AGENTS.md).
