import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { updateBookedLeadSchema } from "../validation/v1.validation";
import { requireOwnerBookingFields } from "./requireOwnerBookingFields";

test("the Owner-only booking update fields need a signed Owner, and only parse where they make sense", () => {
  const send = (body: unknown) => {
    let passed = false, status = 0;
    const res = { status(code: number) { status = code; return this; }, json() { return this; } } as unknown as Response;
    const req = { method: "PATCH", path: "/api/v1/booked-leads/1", originalUrl: "/api/v1/booked-leads/1", headers: {}, header: () => undefined, get: () => undefined, body } as unknown as Request;
    requireOwnerBookingFields(req, res, () => { passed = true; });
    return passed || status;
  };
  assert.equal(send({ deposit_amount: 5 }), true);
  assert.equal(send(undefined), true);
  for (const body of [{ allow_former_agents: true }, { source_granularity_label: "10best Inbounds" }]) assert.ok([401, 403].includes(send(body) as number), JSON.stringify(body));

  const parses = (body: unknown) => updateBookedLeadSchema.safeParse(body).success;
  const agent_allocations = [{ agent_name: "Ann", binder_amount: 5 }];
  assert.deepEqual([
    { agent_allocations, allow_former_agents: true }, { source_granularity_label: "A" },
    { allow_former_agents: true }, { agent_allocations, allow_former_agents: false }, { source_granularity_label: " " }, { source: "a", source_granularity_label: "A" },
  ].map(parses), [true, true, false, false, false, false]);
});
