import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import express, { type Router } from "express";
import { OwnerWorkbookError } from "../services/bookingCompare/ownerWorkbook";
import { createBookingCompareAdminRouter } from "./booking-compare-admin.routes";
import { createBookingCompareCronRouter } from "./booking-compare-cron.routes";

const servers: Array<ReturnType<express.Express["listen"]>> = [];
after(() => servers.forEach((server) => server.close()));
async function serve(router: Router) {
  const server = await new Promise<ReturnType<express.Express["listen"]>>((resolve) => {
    const s = express().use(express.json()).use(router).listen(0, () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("Compare routes: Owner-only reads and Refresh, cron secret, and one status per outcome", async () => {
  process.env.CRON_SECRET = "test-cron-secret";
  let ran = 0;
  let next: () => unknown = () => ({ status: "disabled" });
  const run = (async () => { ran += 1; return next(); }) as never;
  const lists: string[] = [], decisions: unknown[][] = [];
  let decided: unknown;
  const deps = {
    listConflicts: (async (state: string) => { lists.push(state); return {}; }) as never,
    decideConflict: (async (...args: unknown[]) => { decisions.push(args); return decided; }) as never,
    connect: async () => undefined, overview: (async () => ({ enabled: true })) as never, run };
  const gated = await serve(createBookingCompareAdminRouter(deps));
  const open = await serve(createBookingCompareAdminRouter({ ...deps, requireOwner: () => ({ actorId: "o1", actorLabel: "Owner" }) }));
  const cron = await serve(createBookingCompareCronRouter({ connect: async () => undefined, run }));
  const post = (base: string) => fetch(`${base}/api/v1/admin/booking-compare/runs`, { method: "POST" });
  const tick = (secret: string) => fetch(`${cron}/api/cron/booking-compare`, { headers: { authorization: `Bearer ${secret}` } });

  assert.equal((await fetch(`${gated}/api/v1/admin/booking-compare`)).status, 403);
  assert.equal((await post(gated)).status, 403);
  assert.equal((await tick("wrong")).status, 401);
  assert.equal(ran, 0);
  assert.equal((await fetch(`${open}/api/v1/admin/booking-compare`)).status, 200);

  const fail = (error: Error) => () => { throw error; };
  for (const [outcome, refresh, daily] of [
    [() => ({ status: "disabled" }), 409, 200],
    [() => ({ status: "lease_held" }), 409, 200],
    [() => ({ status: "not_connected", run_id: "r" }), 409, 200],
    [() => ({ status: "too_soon" }), 429, 200],
    [() => ({ status: "succeeded", run_id: "r", result: { counts: {}, inputs: {} } }), 200, 200],
    [fail(new OwnerWorkbookError("not_shared", "not shared")), 502, 500],
    [fail(new Error("secret detail")), 500, 500],
  ] as const) {
    next = outcome;
    const [a, b] = [await post(open), await tick("test-cron-secret")];
    assert.deepEqual([a.status, b.status], [refresh, daily]);
    assert.doesNotMatch(await a.text() + await b.text(), /secret detail/);
  }

  const decide = (base: string, body: object) => fetch(`${base}/api/v1/admin/booking-conflicts/${encodeURIComponent("booking:1:money")}/decision`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const keep = { action: "keep_as_is", fingerprint: "a".repeat(64), note: "agreed by phone" };
  assert.equal((await fetch(`${gated}/api/v1/admin/booking-conflicts`)).status, 403);
  assert.equal((await decide(gated, keep)).status, 403);
  assert.deepEqual(decisions, []);
  assert.equal((await fetch(`${open}/api/v1/admin/booking-conflicts`)).status, 200);
  assert.equal((await fetch(`${open}/api/v1/admin/booking-conflicts?state=closed`)).status, 400);
  assert.deepEqual(lists, ["open"]);
  assert.equal((await decide(open, { ...keep, fingerprint: "short" })).status, 400);
  for (const [status, expected] of [["applied", 200], ["stale", 409], ["not_found", 404]] as const) {
    decided = { status, conflict: {} };
    assert.equal((await decide(open, keep)).status, expected);
  }
  assert.deepEqual(decisions[0], ["booking:1:money", keep, { id: "o1", label: "Owner" }]);

  // The MCP reads these two with the plain API key; anyone who comes through the dashboard must be the Owner.
  const ranges: unknown[] = [];
  let sales: unknown = { status: "ok", data: {} };
  const salesDeps = { ...deps, salesToFinalize: (async (range: unknown) => { ranges.push(range); return sales; }) as never,
    verifySheets: (async (input: unknown) => { ranges.push(input); return { checked_at: "now", items: [{ id: "x", outcome: "Verified" }] }; }) as never,
    compareRecords: (async (scope: unknown) => { ranges.push(scope); return sales; }) as never };
  const as = (kind: string) => serve(express.Router().use((req, _res, go) => { Object.assign(req, { vantageAuth: { kind } }); go(); })
    .use(createBookingCompareAdminRouter(salesDeps)));
  const [key, scoped] = [await as("secret"), await as("scoped_key")];
  const day = (base: string, query = "from=2026-12-28&to=2026-12-28", headers = {}, path = "booking-sales-to-finalize") =>
    fetch(`${base}/api/v1/admin/${path}?${query}`, { headers }).then((r) => r.status);
  for (const path of ["booking-sales-to-finalize", "booking-record-comparison", "record-sheet-check"]) {
    assert.equal(await day(gated, undefined, {}, path), 403);
    assert.equal(await day(scoped, undefined, {}, path), 403);
    assert.equal(await day(key, undefined, { "x-vantage-admin-role": "admin" }, path), 403);
  }
  for (const bad of ["from=2026-12-28", "from=2026-12-29&to=2026-12-28", "from=2026-12-20&to=2026-12-27", "from=2026-01-01&to=2026-01-02"]) {
    assert.equal(await day(key, bad), 400, bad);
  }
  assert.deepEqual(ranges, []);
  assert.equal(await day(key, "from=2026-12-21&to=2026-12-27"), 200);
  assert.deepEqual(ranges, [{ from: "2026-12-21", to: "2026-12-27" }]);
  for (const [query, status] of [["job_no=P5550001", 200], ["job_no=", 400], ["job_no=P5550001&from=2026-12-28", 400], ["from=2026-12-28&to=2026-12-28", 200]] as const) {
    assert.equal(await day(key, query, {}, "booking-record-comparison"), status, query);
  }
  assert.deepEqual(ranges.slice(1), [{ job_no: "P5550001" }, { from: "2026-12-28", to: "2026-12-28" }]);
  const id = "A".repeat(24);
  for (const [query, status] of [[`entity_model=BookedLead&id=${id}`, 200], [`entity_model=Customer&id=${id}`, 400], ["entity_model=BookedLead&id=1", 400]] as const) {
    assert.equal(await day(key, query, {}, "record-sheet-check"), status, query);
  }
  assert.deepEqual(ranges.at(-1), { entity_model: "BookedLead", ids: [id.toLowerCase()] });
  sales = { status: "not_connected" };
  assert.equal(await day(key), 409);

  const { crons } = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: Array<{ path: string; schedule: string }> };
  assert.equal(crons.find((c) => c.path === "/api/cron/booking-compare")?.schedule, "15 11 * * *");
});
