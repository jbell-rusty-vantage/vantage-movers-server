# Second Top10 inbound number — production assignment verified

Recorded December 3, 2026 (America/New_York).

> **Superseded December 28, 2026.** The Owner retired **(888) 397-1005**. **(888) 724-0625** is the only Top10 number. Do not assign the retired number again. The rest of this page is history.

## Confirmed request

The operator confirmed on December 3 that **(888) 397-1005** should be the second Top10 inbound channel. A direct read of the production `vantagemovers` database found the requested assignment already active.

## Production receipt, December 3

- **(888) 397-1005** has one active assignment, effective December 1 at 3:52:50 p.m. Eastern. Its source is `top10_leads` and its call feed is `top10_leads_call`, labeled **Top10 Inbounds**. The stored RingCentral directory matches the number's extension ID `63411307023` to **TOP 10 INBOUNDS 2**, extension **522**. The registry recorded successful provider validation December 1 at 3:52:31 p.m. Eastern.
- **(888) 724-0625** has one active assignment to the same call feed. Its directory entry is **TOP 10 INBOUNDS**, extension **529**. Both provider queue matches come from the November 28 directory snapshot.
- The call-lead lookup found zero records tied to the new assignment or to the second route or dialed number with a call start after cutover. The original route returned 275 records under **Top10 Inbounds**. End-to-end proof for the second number awaits a qualifying call. This verification made no production writes.

**(888) 724-0625** is the existing Top10 number. Both numbers should serve Top10. The requested change applies to inbound call processing.

## Evidence before the signed-in verification

- The [Top10 LP Miro note](https://miro.com/app/board/uXjVHJNbCY8=/?moveToWidget=3458764674545709137) explicitly says “Number for top10 Site: (888) 724-0625.”
- The legacy seed/reference map in `src/services/ringcentral/call-lead-sources.ts` assigns `+18887240625` to `Top10 Inbounds` / `top10_leads` and `+18883971005` to `GetMovers Inbounds` / `get_movers_leads`. It is not the production routing authority.
- Production routing uses the Operations Registry. The December 3 read of `GET /api/v1/admin/ringcentral/inbound-routes` returned HTTP 403, so neither the current registry assignment nor the live RingCentral queue was verified.
- This handoff changes documentation only; no route, attribution, queue or historical data was changed.

## Original reassignment procedure (historical)

1. Record the actual cutover time with its timezone when the production change is applied.
2. Obtain an authorized registry read with assignment history and a RingCentral queue check. Resolve the real route ID for `+18883971005` and the active **call** Source Granularity ID for Top10; do not infer IDs or reuse the form feed. If the assignment already matches, avoid a duplicate reassignment.
3. If reassignment is needed, use the signed Owner registry workflow, with fresh route validation as required: `POST /api/v1/admin/ringcentral/inbound-routes/:id/reassign`, body `{ "source_granularity_id": "<verified Top10 call granularity ID>", "reason": "<confirmed Owner instruction and timing>" }`. The existing command closes the prior assignment, opens the new one and audits the change. It uses execution time; the HTTP body does not support a historical effective date. Handle any earlier cutover as a separately reviewed correction, not an invented request field or direct Mongo update.
4. Verify provider queue metadata and the new active assignment, then check a subsequent qualifying inbound call resolves to Top10 with the expected source snapshots, CPL and reporting/Sheets attribution. Reassignment alone does not establish that historical leads or billing were corrected.
5. If historical correction is confirmed, first inventory affected calls and downstream records for the exact interval, prepare a bounded correction plan through supported commands, and verify the resulting reports. Preserve legitimate earlier GetMovers attribution. Update this record with the confirmed outcome and proof.

Runtime data belongs in the registry; changing the legacy seed map alone will not reassign production traffic. Any fixture/documentation alignment should preserve the earlier mapping's provenance.
