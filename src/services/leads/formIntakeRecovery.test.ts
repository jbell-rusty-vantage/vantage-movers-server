import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { withRuntimeDomainOverrides } from "../../config/domain";
import { createFormLeadSchema } from "../../validation/v1.validation";
import { createVantageApiSecretActor } from "../domainCommands/existingWriteContext";
import { DomainCommandIdempotencyConflictError } from "../domainCommands/types";
import { ServiceUnavailableError, ValidationError } from "../errors";
import { consumeFormRecovery, createWebsiteFormWithRecovery, type FormIntake, type FormRecoveryMessage } from "./formIntakeRecovery";
import { postWhileMongoOffline } from "./websiteGranotRecovery";

function quote(): FormIntake {
  const id = new mongoose.Types.ObjectId().toHexString();
  const actor = createVantageApiSecretActor(id);
  return {
    data: createFormLeadSchema.parse({ source_company: "top10_leads", source_company_site: "vantagemoves.com/top10",
      name: "Synthetic Recovery", phone_number: "2025550191", email: "test@example.com",
      pickup_zip: "10001", destination_zip: "94105", move_size: "Studio", post_to_granot: true }),
    context: { command_id: id, idempotency_key: id, payload_checksum: "1".repeat(64), actor, initiator: actor,
      provenance: { origin: "vantage_admin", run_id: null, source_receipt_id: null, source_connection_key: null } },
  };
}

test("a validated website form survives independent intake, Mongo, queue and Granot failures", async () => {
  for (const scenario of [
    { name: "secondary failure", mongo: true, queue: false, crm: true, result: "queued", order: "create,retain,sendRetained" },
    { name: "permanent refusal", error: new ValidationError("inactive source"), mongo: true, queue: false, crm: true, result: "queued", order: "create,retain,sendRetained" },
    { name: "database outage", mongo: false, queue: true, crm: true, result: "queued", order: "create,retain,deliver" },
    { name: "only Granot available", mongo: false, queue: false, crm: true, result: "granot_only", order: "create,retain,deliver,sendOffline,backfill,retain" },
    { name: "all unavailable", mongo: false, queue: false, crm: false, result: "unavailable", order: "create,retain,deliver,sendOffline,backfill,retain" },
  ]) {
    const calls: string[] = [];
    const intake = quote();
    const run = () => createWebsiteFormWithRecovery(intake, {
      create: async () => { calls.push("create"); throw scenario.error ?? new Error("create failed"); },
      retain: async () => { calls.push("retain"); if (!scenario.mongo) throw new Error("mongo offline"); },
      enqueue: async (message) => { calls.push(message.kind); if (!scenario.queue) throw new Error("queue offline"); },
      sendRetained: async () => { calls.push("sendRetained"); return "synced" as const; },
      sendOffline: async () => { calls.push("sendOffline"); return { status: scenario.crm ? "synced" : "review", response: "" }; },
    });
    if (scenario.result === "unavailable") await assert.rejects(run, ServiceUnavailableError);
    else assert.equal((await run()).kind, scenario.result, scenario.name);
    assert.equal(calls.join(","), scenario.order, scenario.name);
  }

  await assert.rejects(() => createWebsiteFormWithRecovery(quote(), {
    create: async () => { throw new DomainCommandIdempotencyConflictError(); },
    retain: async () => assert.fail("reused key retained"),
    enqueue: async () => assert.fail("reused key enqueued"),
    sendOffline: async () => assert.fail("reused key posted"),
  }), DomainCommandIdempotencyConflictError);
});

test("the visitor is answered before Granot, and a background failure is handed off or contained", async () => {
  for (const scenario of [
    { name: "delivered", status: "synced", queued: [] },
    { name: "Mongo lost right after the commit", status: "unconfirmed", queued: ["deliver"] },
    { name: "follow-up crashed", status: null, queued: [] },
  ]) {
    const queued: string[] = [];
    const background: Promise<unknown>[] = [];
    let granotAnswers = () => {};
    const granot = new Promise<void>((resolve) => { granotAnswers = resolve; });
    const saved = (crm_sync_status: string) => ({ lead: { post_to_granot: true }, crm_sync_status }) as never;
    const outcome = await createWebsiteFormWithRecovery(quote(), {
      create: async (_intake, runInBackground) => {
        runInBackground!(async () => {
          await granot;
          if (!scenario.status) throw new Error("follow-up crashed");
          return saved(scenario.status);
        });
        return { command: {} as never, data: saved("pending") };
      },
      keepAlive: (work) => { background.push(work); },
      enqueue: async (message) => { queued.push(message.kind); },
      retain: async () => assert.fail("a saved lead needs no intake receipt"),
      sendRetained: async () => assert.fail("a saved lead is delivered from its own row"),
    });
    assert.equal(outcome.kind, "created", scenario.name);
    assert.equal(background.length, 1, "the platform must be told to keep the work alive");
    granotAnswers();
    await Promise.all(background);
    assert.deepEqual(queued, scenario.queued, scenario.name);
  }
});

test("Mongo backfill redelivery preserves the Granot receipt and never reposts", async () => {
  const intake = quote();
  const messages: FormRecoveryMessage[] = [];
  let posts = 0;
  const evidence = { status: "synced" as const, response: "1234,0,OK,1,1" };
  await consumeFormRecovery({ kind: "deliver", intake }, {
    sendOffline: async (request) => { posts++; assert.equal(request.data.ref_no, ""); return evidence; },
    enqueue: async (message) => { messages.push(message); },
  });
  const backfill = messages[0]!;
  assert.equal(backfill.kind, "backfill");
  await assert.rejects(() => consumeFormRecovery(backfill, { retain: async () => { throw new Error("still offline"); } }), /still offline/);
  await consumeFormRecovery(backfill, {
    retain: async (request, result) => { assert.equal(request.context.command_id, intake.context.command_id); assert.deepEqual(result, evidence); },
    sendOffline: async () => assert.fail("backfill reposted"),
  });
  assert.equal(posts, 1);
});

test("disconnected Mongo still permits only our own website forms, each under its own Granot label", async (t) => {
  const old = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "production";
  t.after(() => { if (old === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = old; });
  assert.equal(mongoose.connection.readyState, 0);
  const forms: URLSearchParams[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    forms.push(new URLSearchParams(String(init.body)));
    return new Response("1234,0,OK,1,1");
  });
  await withRuntimeDomainOverrides({ testMode: false }, async () => {
    for (const ref of ["", "partner-123"]) {
      const intake = quote();
      intake.data.ref_no = ref;
      assert.equal((await postWhileMongoOffline(intake))?.status, "synced");
    }
    const disabled = quote();
    disabled.data.post_to_granot = false;
    await postWhileMongoOffline(disabled);
    for (const [source_company, source_company_site] of [
      ["main_site", "vantagequotes.com"],
      ["main_site", "vantagehomemovers.com"],
      ["tbm_leads", "vantagequotes.com/tbm"],
      ["tbm_prime_leads", "vantagequotes.com/tbm-primes"],
      // Never eligible: an unknown site, or one page's source with another page's site.
      ["top10_leads", "other"],
      ["main_site", "vantagequotes.com/tbm"],
    ] as const) {
      const intake = quote();
      Object.assign(intake.data, { source_company, source_company_site });
      await postWhileMongoOffline(intake);
    }
    const wordpress = quote();
    wordpress.data.wordpress_submission_key = "wp-1";
    await postWhileMongoOffline(wordpress);
  });
  assert.deepEqual(forms.map(form => [form.get("label"), form.get("leadno")]),
    [["Top10 Forms", ""], ["Top10 Forms", "partner-123"], ["Main Site Forms", ""], ["Main Site Forms", ""], ["TBM Forms", ""], ["TBM Prime Forms", ""]]);
});
