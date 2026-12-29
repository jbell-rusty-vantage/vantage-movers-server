import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import mongoose from "mongoose";
import { FormLead, type FormLeadDocument } from "../../models/FormLead";
import { submitFormLeadToCrm } from "./crm.service";
import { CRM_FORM_LEAD_ENDPOINT } from "./crmConfig";
import { deliveryEvidence } from "./formLeadDelivery";

const originalFetch = globalThis.fetch;
const originalEnv = {
  nodeTestContext: process.env.NODE_TEST_CONTEXT,
  vercelEnv: process.env.VERCEL_ENV,
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  restoreEnv("NODE_TEST_CONTEXT", originalEnv.nodeTestContext);
  restoreEnv("VERCEL_ENV", originalEnv.vercelEnv);
});

type FetchCall = {
  input: Parameters<typeof fetch>[0];
  init: Parameters<typeof fetch>[1];
};

function stubFetch(
  responder: (call: FetchCall) => Promise<Response> | Response,
): FetchCall[] {
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input, init) => {
    const call = { input, init } as FetchCall;
    calls.push(call);
    return responder(call);
  }) as typeof fetch;
  return calls;
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

function hydrateFormLead(
  overrides: Partial<FormLeadDocument> = {},
): FormLeadDocument {
  return FormLead.hydrate({
    _id: new mongoose.Types.ObjectId(),
    name: "Jane Customer",
    pickup_zip: "07030",
    destination_zip: "33139",
    email: "jane@example.com",
    phone_number: "555-111-2222",
    move_size: "2 Bedrooms",
    move_date: new Date(Date.UTC(2026, 4, 28)),
    lid: "LID6a6255e58ad8d",
    ref_no: "DT_czj2atkThs",
    ...overrides,
  }) as FormLeadDocument;
}

test("only Granot's own refusal is final; every other failure is sent again until attempts run out", async () => {
  for (const [http, body, expected] of [
    [200, "81577411,0,OK,1,1", "synced"], [200, "0,1,Rejected,0,0", "failed"],
    [200, "81698213,15,DUPLICATE,1,1\r\n", "synced"],
    [429, "throttled", "pending"], [503, "unavailable", "pending"], [403, "forbidden", "pending"],
    [200, "<html>Down, back soon, sorry</html>", "pending"], [0, "", "pending"],
  ] as const) {
    stubFetch(() => {
      if (http === 0) throw new Error("timeout");
      return new Response(body, { status: http });
    });
    const result = await submitFormLeadToCrm(hydrateFormLead());
    assert.equal(deliveryEvidence(result, 1).status, expected, body);
    assert.equal(deliveryEvidence(result, 8).status, expected === "pending" ? "review" : expected, body);
  }
});

test("submitFormLeadToCrm POSTs to the Granot lead gateway with the urlencoded payload", async () => {
  const lead = hydrateFormLead({ local: "local" });
  const calls = stubFetch(() => new Response("OK", { status: 200 }));

  await submitFormLeadToCrm(lead);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, CRM_FORM_LEAD_ENDPOINT);
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(
    (calls[0].init?.headers as Record<string, string>)?.["Content-Type"],
    "application/x-www-form-urlencoded",
  );
  const body = String(calls[0].init?.body ?? "");
  assert.match(body, /label=Main\+Site\+Forms/);
  assert.match(body, /firstname=Jane/);
  assert.match(body, /lastname=Customer/);
  assert.match(body, /leadno=DT_czj2atkThs/);
  assert.match(body, /notes=LID6a6255e58ad8d/);
  assert.match(body, /servtypeid=102(&|$)/);
});

test("submitFormLeadToCrm catches network errors and returns ok=false with status 0 and an error message", async () => {
  const lead = hydrateFormLead();
  stubFetch(() => {
    throw new Error("ECONNRESET");
  });

  const result = await submitFormLeadToCrm(lead);

  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.equal(result.responseText, "");
  assert.equal(result.error, "ECONNRESET");
  assert.equal(result.payload.leadno, "DT_czj2atkThs");
  assert.equal(result.payload.notes, "LID6a6255e58ad8d");
});
