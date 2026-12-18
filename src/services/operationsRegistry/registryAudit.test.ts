import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ClientSession } from "mongoose";
import {
  getRegistryCacheInvalidationLogForTests,
  resetRegistryCacheInvalidationForTests,
} from "./cacheInvalidation";
import { withRegistryMutation } from "./registryAudit";
import type { RegistryActorContext, TransactionRunner } from "./types";

const ACTOR: RegistryActorContext = {
  actorType: "owner",
  actorId: "admin_123",
  actorLabel: "owner@example.test",
  actorRole: "owner",
  requestId: "req_audit_1",
};

afterEach(() => {
  resetRegistryCacheInvalidationForTests();
});

test("withRegistryMutation rolls back when audit insert fails", async () => {
  let mutationAttempted = false;
  let transactionCommitted = false;

  const failingTransaction: TransactionRunner = async (fn) => {
    const session = {} as ClientSession;
    try {
      const result = await fn(session);
      transactionCommitted = true;
      return result;
    } catch (error) {
      transactionCommitted = false;
      throw error;
    }
  };

  await assert.rejects(
    () =>
      withRegistryMutation(
        {
          actor: ACTOR,
          audit: {
            entityType: "agent",
            entityId: "507f1f77bcf86cd799439011",
            action: "update",
            before: { name: "Before" },
            after: { name: "After", api_secret: "hidden" },
          },
          mutate: async () => {
            mutationAttempted = true;
            return { ok: true };
          },
          invalidateKeys: ["agents"],
        },
        {
          withTransaction: failingTransaction,
          insertAudit: async () => {
            throw new Error("audit insert failed");
          },
        },
      ),
    /audit insert failed/,
  );

  assert.equal(mutationAttempted, true);
  assert.equal(transactionCommitted, false);
  assert.deepEqual(getRegistryCacheInvalidationLogForTests(), []);
});

test("withRegistryMutation invalidates caches only after commit", async () => {
  const committed: string[] = [];

  const okTransaction: TransactionRunner = async (fn) => fn({} as ClientSession);

  const result = await withRegistryMutation(
    {
      actor: ACTOR,
      audit: {
        entityType: "merchant",
        entityId: "507f1f77bcf86cd799439012",
        action: "create",
        after: { name: "Acme" },
        metadata: { request_id: ACTOR.requestId },
      },
      mutate: async () => {
        committed.push("mutated");
        return { id: "507f1f77bcf86cd799439012" };
      },
      invalidateKeys: ["merchants", "registry-overview"],
    },
    {
      withTransaction: okTransaction,
      insertAudit: async () => {
        committed.push("audited");
      },
    },
  );

  assert.deepEqual(committed, ["mutated", "audited"]);
  assert.equal(result.id, "507f1f77bcf86cd799439012");
  assert.deepEqual(getRegistryCacheInvalidationLogForTests(), [
    ["merchants", "registry-overview"],
  ]);
});

test("duplicate mutation request IDs fail as a stable replay conflict", async () => {
  await assert.rejects(
    () =>
      withRegistryMutation(
        {
          actor: ACTOR,
          audit: {
            entityType: "agent",
            entityId: "507f1f77bcf86cd799439011",
            action: "update",
          },
          mutate: async () => ({ ok: true }),
        },
        {
          withTransaction: async (fn) => fn({} as ClientSession),
          insertAudit: async () => {
            throw {
              code: 11000,
              keyPattern: { request_id: 1 },
              keyValue: { request_id: ACTOR.requestId },
            };
          },
        },
      ),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "This registry request was already processed." &&
      "registryCode" in error &&
      error.registryCode === "REGISTRY_DUPLICATE_IDENTIFIER",
  );
});

test("identity changes bind active agents and current image to the audited compare-and-set",async()=>{
  const {identityEdit,identityPlan}=await import("./identities.js");
  const id="a".repeat(24);
  const key="identities/11111111-1111-4111-8111-111111111111.jpg";
  for(const kind of ["agent","source_company"] as const){
    const before=identityEdit.parse({kind,id,jpeg:null,previous:key});
    const clear=identityPlan(before,null);
    assert.equal(clear.match.image_ref,key);
    assert.equal("active" in clear.match,kind==="agent");
    assert.deepEqual(clear.audit.before,{image_ref:key});
    assert.deepEqual(clear.audit.after,{image_ref:null});
    assert.equal(clear.audit.entityType,kind);
    assert.ok("$unset" in clear.change);
    assert.throws(()=>identityEdit.parse({...before,previous:"other/file.jpg"}));
    assert.throws(()=>identityEdit.parse({...before,jpeg:"/9j/"+"A".repeat(65536)}));
  }
});
