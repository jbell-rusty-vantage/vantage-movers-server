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
  const deps = { connect: async () => undefined, overview: (async () => ({ enabled: true })) as never, run };
  const gated = await serve(createBookingCompareAdminRouter(deps));
  const open = await serve(createBookingCompareAdminRouter({ ...deps, requireOwner: () => undefined }));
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
  const { crons } = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: Array<{ path: string; schedule: string }> };
  assert.equal(crons.find((c) => c.path === "/api/cron/booking-compare")?.schedule, "15 11 * * *");
});
