import assert from "node:assert/strict";
import test from "node:test";
import { listRoutes } from "../route-inventory";

// test-isolation: process

/** Routes that answer without a guard middleware. Each checks its caller itself, or is meant to be public. */
const NO_GUARD_MIDDLEWARE = new Set([
  "GET /",
  "GET /health",
  "GET /db",
  "POST /api/v1/extension/auth/login",
  "POST /api/v1/extension/auth/refresh",
  "GET /api/v1/extension/auth/me",
  "POST /api/v1/extension/auth/logout",
  "GET /api/webhooks/ringcentral",
  "POST /api/webhooks/ringcentral",
  "GET /api/webhooks/ringcentral-local",
  "POST /api/webhooks/ringcentral-local",
  "POST /api/webhooks/twilio/message-status",
  "POST /api/webhooks/twilio/voice",
  "POST /api/webhooks/twilio/voice/completed",
  "POST /api/webhooks/twilio/voice/status",
]);

test("a route without a login or signature guard must be on the reviewed list, and no route hides another", async () => {
  const routes = await listRoutes();
  const open = routes.filter((route) => !route.guards.some((guard) => guard.startsWith("require")));
  assert.deepEqual(open.map((route) => `${route.method} ${route.path}`).filter((route) => !NO_GUARD_MIDDLEWARE.has(route)), []);
  assert.deepEqual(routes.filter((route) => !route.reachable).map((route) => route.path), []);
});
