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

The reviewed handlers in `src/routes` define the active routes. The [operator catalog](../../../.cursor/skills/hit-vantage-api/SKILL.md#route-catalog) also covers writes and Owner-signed operations. Use the Owner proxy or an authorized signed caller for those routes. Granot webhook authentication has its own secret. Local startup and replica recovery are in [CLOUD_AGENTS.md](../../../CLOUD_AGENTS.md).
