import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, test } from "node:test";
import express from "express";
import type { CaptureGranotLifecycleWebhookInput } from "../services/granotLifecycle/capture";
import {
  getGranotLifecycleCaptureFailures,
  resetGranotLifecycleMetrics,
} from "../services/granotLifecycle/metrics";
import { captureGranotLifecycleLogs } from "../services/granotLifecycle/testLifecycleLogCapture";
import { createGranotWebhookRouter } from "./granot-webhook.routes";

const SYNTHETIC_SECRET = "synthetic-expected-secret";
const captures: CaptureGranotLifecycleWebhookInput[] = [];
const storedBookings: CaptureGranotLifecycleWebhookInput[] = [];
const published: Array<{ receipt_id: string }> = [];
let captureShouldFail = false;
let publishShouldFail = false;
let publishShouldThrow = false;

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(
  createGranotWebhookRouter({
    capture: async (input) => {
      if (captureShouldFail) throw new Error("storage unavailable");
      captures.push(input);
      return { receipt_id: `receipt-${captures.length}` };
    },
    storeBooking: async (input) => {
      if (captureShouldFail) throw new Error("bucket unavailable");
      storedBookings.push(input);
      return { receipt_id: `stored-${storedBookings.length}` };
    },
    publish: async (message) => {
      if (publishShouldThrow) {
        throw new Error("publisher leaked");
      }
      if (publishShouldFail) {
        return { published: false };
      }
      published.push(message);
      return { published: true };
    },
  }),
);

let baseUrl = "";
let server: ReturnType<typeof app.listen>;
const originalSecret = process.env.GRANOT_WEBHOOK_SECRET;

before(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  restoreSecret();
  await new Promise<void>((resolve, reject) =>
    server.close((error?: Error) => (error ? reject(error) : resolve())),
  );
});

afterEach(() => {
  captures.length = 0;
  storedBookings.length = 0;
  published.length = 0;
  captureShouldFail = false;
  publishShouldFail = false;
  publishShouldThrow = false;
  resetGranotLifecycleMetrics();
  restoreSecret();
});

test("[AC-01] missing configuration returns 500 and reaches neither capture nor publisher", async () => {
  delete process.env.GRANOT_WEBHOOK_SECRET;
  const response = await post("lead-created", { job_no: "567632" }, SYNTHETIC_SECRET);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    ok: false,
    error: "Granot webhook authentication is not configured",
  });
  assert.equal(captures.length, 0);
  assert.equal(published.length, 0);
});

test("[AC-01] missing, wrong, nonscalar, and mismatched dual secrets return exact 401 and create no receipt", async () => {
  process.env.GRANOT_WEBHOOK_SECRET = SYNTHETIC_SECRET;
  const missing = await post("lead-created", { job_no: "567632" });
  const wrong = await post("lead-created", { job_no: "567632" }, "synthetic-wrong-secret");
  const mismatched = await fetch(`${baseUrl}/api/webhooks/granot/lead-created`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-secret": SYNTHETIC_SECRET,
    },
    body: JSON.stringify({
      "x-api-secret": "synthetic-wrong-secret",
      job_no: "567632",
    }),
  });
  const nonscalar = await fetch(`${baseUrl}/api/webhooks/granot/lead-created`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      "x-api-secret": [SYNTHETIC_SECRET],
      job_no: "567632",
    }),
  });

  for (const response of [missing, wrong, mismatched, nonscalar]) {
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      ok: false,
      code: "GRANOT_WEBHOOK_UNAUTHORIZED",
      error: "Unauthorized",
    });
  }
  assert.equal(captures.length, 0);
  assert.equal(published.length, 0);
});

test("all three Granot routes reject both internal slots and the provider credential", async () => {
  const bindings = ["VANTAGE_API_SECRET", "VANTAGE_API_SECRET_NEXT", "VANTAGE_SCOPED_API_KEYS"];
  const prior = bindings.map(name => [name, process.env[name]] as const);
  try {
    process.env.GRANOT_WEBHOOK_SECRET = SYNTHETIC_SECRET;
    process.env.VANTAGE_API_SECRET = "fixture-current";
    process.env.VANTAGE_API_SECRET_NEXT = "fixture-candidate";
    process.env.VANTAGE_SCOPED_API_KEYS = JSON.stringify([{ name: "provider", secret: "fixture-provider", method: "POST", path: "/api/v1/form-leads" }]);
    for (const path of ["lead-created", "priority-updated", "booking-status-changed"]) {
      for (const key of ["fixture-current", "fixture-candidate", "fixture-provider"]) {
        assert.equal((await post(path, {}, key)).status, 401);
      }
    }
    assert.equal(captures.length, 0);
    assert.equal(published.length, 0);
  } finally {
    for (const [name, value] of prior) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("[AC-01][AC-35] JSON body, form body, and header secrets authenticate and strip the credential before capture", async () => {
  process.env.GRANOT_WEBHOOK_SECRET = SYNTHETIC_SECRET;

  const header = await post("lead-created", { job_no: "567632" }, SYNTHETIC_SECRET);
  assert.equal(header.status, 202);
  assert.deepEqual(await header.json(), {
    ok: true,
    accepted: true,
    event_type: "lead_created",
    receipt_id: "receipt-1",
  });

  const jsonBody = await fetch(`${baseUrl}/api/webhooks/granot/priority-updated`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      "x-api-secret": SYNTHETIC_SECRET,
      priority: "1",
    }),
  });
  assert.equal(jsonBody.status, 202);
  assert.deepEqual(await jsonBody.json(), {
    ok: true,
    accepted: true,
    event_type: "priority_updated",
    receipt_id: "receipt-2",
  });

  const form = await fetch(`${baseUrl}/api/webhooks/granot/booking-status-changed`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      "x-api-secret": SYNTHETIC_SECRET,
      event_type: "booked",
      job_no: "567632",
    }),
  });
  assert.equal(form.status, 202);
  assert.deepEqual(await form.json(), {
    ok: true,
    accepted: true,
    event_type: "booking_status_changed",
    receipt_id: "stored-1",
  });

  assert.equal(captures.length, 2);
  assert.deepEqual(
    [...captures, ...storedBookings].map((capture) => capture.authentication_method),
    ["header_secret", "body_secret", "body_secret"],
  );
  assert.deepEqual(captures[0]?.payload, { job_no: "567632" });
  assert.deepEqual(captures[1]?.payload, { priority: "1" });
  assert.deepEqual(storedBookings[0]?.payload, {
    event_type: "booked",
    job_no: "567632",
  });
  assert.equal(JSON.stringify([captures, storedBookings]).includes(SYNTHETIC_SECRET), false);
  assert.equal(
    JSON.stringify([...captures, ...storedBookings].map((capture) => capture.headers)).includes("x-api-secret"),
    false,
  );
  assert.deepEqual(
    published.map((message) => message.receipt_id),
    ["receipt-1", "receipt-2"],
  );
});

test("[AC-02] each route is stored before 202 under its own class, and a booking event never reaches MongoDB or the queue", async () => {
  process.env.GRANOT_WEBHOOK_SECRET = SYNTHETIC_SECRET;
  const cases = [
    ["lead-created", "lead_created", { unfamiliar: { nested: [1, "two", null] } }],
    ["priority-updated", "priority_updated", ["shape", { is: "unknown" }]],
    [
      "booking-status-changed",
      "booking_status_changed",
      { fields_from_granot: { can_change_later: true } },
    ],
  ] as const;

  for (const [path, eventType, payload] of cases) {
    const response = await post(path, payload, SYNTHETIC_SECRET);
    assert.equal(response.status, 202);
    const body = await response.json();
    assert.deepEqual(body, {
      ok: true,
      accepted: true,
      event_type: eventType,
      receipt_id: body.receipt_id,
    });
    assert.match(body.receipt_id, eventType === "booking_status_changed" ? /^stored-/ : /^receipt-/);
  }

  assert.deepEqual(
    captures.map((capture) => capture.route_event_class),
    ["lead_created", "priority_updated"],
  );
  assert.deepEqual(storedBookings.map((stored) => stored.route_event_class), ["booking_status_changed"]);
  assert.equal(published.length, 2);
});

test("[AC-01] capture failure returns safe 503, creates no publish, and stays distinct from queue failure", async (t) => {
  process.env.GRANOT_WEBHOOK_SECRET = SYNTHETIC_SECRET;
  captureShouldFail = true;
  const logs = captureGranotLifecycleLogs();
  t.after(() => logs.restore());
  for (const [path, payload] of [["priority-updated", { priority: 7 }], ["booking-status-changed", { event_type: "booked" }]] as const) {
    const response = await post(path, payload, SYNTHETIC_SECRET);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      ok: false,
      error: "Webhook receipt could not be stored",
    });
  }
  assert.equal(captures.length + storedBookings.length, 0);
  assert.equal(published.length, 0);
  assert.equal(getGranotLifecycleCaptureFailures(), 2);
  // One structured log line per failure; the same emit feeds the Health capture_unavailable counter.
  assert.deepEqual(logs.keys(), ["granot_lifecycle.capture.failed", "granot_lifecycle.capture.failed"]);
  assert.equal(logs.find("granot_lifecycle.queue.publish_failed"), undefined);
});

test("[AC-02] publish failure cannot change 202 or the accepted receipt", async () => {
  process.env.GRANOT_WEBHOOK_SECRET = SYNTHETIC_SECRET;
  publishShouldFail = true;
  const failed = await post("lead-created", { job_no: "567632" }, SYNTHETIC_SECRET);
  assert.equal(failed.status, 202);
  assert.deepEqual(await failed.json(), {
    ok: true,
    accepted: true,
    event_type: "lead_created",
    receipt_id: "receipt-1",
  });
  assert.equal(captures.length, 1);

  publishShouldFail = false;
  publishShouldThrow = true;
  const leaked = await post("lead-created", { job_no: "567632" }, SYNTHETIC_SECRET);
  assert.equal(leaked.status, 202);
  assert.deepEqual(await leaked.json(), {
    ok: true,
    accepted: true,
    event_type: "lead_created",
    receipt_id: "receipt-2",
  });
});

function post(path: string, payload: unknown, secret?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secret) headers["x-api-secret"] = secret;
  return fetch(`${baseUrl}/api/webhooks/granot/${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
}

function restoreSecret() {
  if (originalSecret === undefined) {
    delete process.env.GRANOT_WEBHOOK_SECRET;
  } else {
    process.env.GRANOT_WEBHOOK_SECRET = originalSecret;
  }
}
