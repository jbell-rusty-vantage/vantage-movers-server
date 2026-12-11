---
type: Reference
title: Main server workflow implementation map
description: Routes, queues, application services and proof paths for Form Leads, Call Leads, Bookings, Granot, Google Cloud Storage retirement and Master Sheets.
status: active
tags: [lead-lifecycle, bookings, granot, retirement, gcs, sheet-sync, queues]
---

# Main server workflow implementation map

Use these maps to trace the code that runs today. Each map links to the service contracts and runbooks for business rules, operational diagnostics and local proof.

| Workflow | Start here |
| --- | --- |
| Form Lead or Call Lead through Booking | [Lead-to-Booking code map](lead-to-booking-code-map.md) for web form and RingCentral ingress, identity and attribution, official Booking creation and retry paths. |
| Granot scheduled automation and webhooks | [Granot ingress code map](granot-ingress-code-map.md) for cron admission, collection, lead updates, webhook receipts and lifecycle recovery. |
| MongoDB collection document retirement and Google Cloud Storage | [Document retirement code map](document-retirement-code-map.md) for policy, timers, archive verification, guarded deletion and recovery. |
| Google Sheets and Sheet Sync | [Sheet Sync code map](sheet-sync-code-map.md) for outbox, queue and cron, row routing, provider retry and independent delivery verification. |

The [Express app](../../src/app.ts) mounts route modules. [Vercel configuration](../../vercel.json) defines scheduled paths and Queue triggers. Use the [operator workflow map](README.md) when starting from an incident and the [knowledge catalog](../index.md) for authoritative lifecycle and service contracts.

The separate `vantage-operations-server` repository owns transportation pricing and the live Mongo Health view. Its `docs/code-map.md` traces its routes and storage. This server owns the workflows above.
