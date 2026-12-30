import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import app from "./app";

test("security headers never stop the quote site from submitting a form", async (t) => {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/form-leads`, {
    method: "OPTIONS",
    headers: {
      origin: "https://vantagequotes.com",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type,x-api-secret",
    },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://vantagequotes.com");
  assert.match(response.headers.get("access-control-allow-headers") ?? "", /Content-Type.*x-api-secret/i);
  assert.equal(response.headers.get("cross-origin-resource-policy"), "cross-origin");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("strict-transport-security"), null, "Vercel sends a longer one");
});
