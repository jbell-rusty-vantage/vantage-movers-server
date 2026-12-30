import assert from "node:assert/strict";
import test from "node:test";
import type { RingCentralProcessedCallDocument } from "./processed-calls-store";
import {
  ingestRingCentralQualifiedCall,
  type RingCentralIngestDependencies,
  type RingCentralQualifiedCall,
} from "./ringcentral-call-lead-ingest.service";

function call(
  ingestionSource: "webhook" | "call_log_sync" = "webhook",
): RingCentralQualifiedCall {
  return {
    ingestionSource,
    telephonySessionId: "u20-session",
    sessionId: "u20-session",
    partyId: ingestionSource === "webhook" ? "u20-party" : null,
    callLogId: ingestionSource === "call_log_sync" ? "u20-log" : null,
    sourceCompany: "main_site",
    sourceLabel: "Synthetic Calls",
    routeResolution: {
      route_id: "507f1f77bcf86cd799439001",
      assignment_id: "507f1f77bcf86cd799439002",
      normalized_target_number: "+15550000001",
      company_id: "507f1f77bcf86cd799439003",
      company_slug: "main_site",
      company_label_snapshot: "Synthetic Company",
      granularity_id: "507f1f77bcf86cd799439004",
      granularity_key: "synthetic_calls",
      granularity_label_snapshot: "Synthetic Calls",
      crm_label_snapshot: "Synthetic Calls",
    },
    callerPhoneNumber: "5550002001",
    callerName: "Synthetic Caller",
    targetPhoneNumber: "+15550000001",
    targetName: "Synthetic Queue",
    answeredAt: new Date("2026-08-18T16:00:01.000Z"),
    terminalAt: new Date("2026-08-18T16:03:01.000Z"),
    startTime: new Date("2026-08-18T16:00:00.000Z"),
    durationSeconds: 180,
    qualificationReason: "synthetic_qualified",
  };
}

const noEvent: RingCentralIngestDependencies["recordEvent"] = async () => null;

test("processed replay captures final evidence before returning without creating or requalifying a lead", async () => {
  const descriptor = call("call_log_sync");
  descriptor.finalCallLogResult = {
    result: "Missed", answered: false, callLogId: descriptor.callLogId, observedAt: new Date(),
  };
  const leadId = "507f1f77bcf86cd799439011";
  const order: string[] = [];
  const result = await ingestRingCentralQualifiedCall(descriptor, new Date(), {
    findProcessedCall: async () => ({
      status: "lead_created", callLeadId: leadId, duplicate: false, duplicateReason: "unique",
    } as RingCentralProcessedCallDocument),
    resolveWriteMode: () => "create",
    persistFinalResult: async (received, id) => {
      assert.equal(received, descriptor);
      assert.equal(id, leadId);
      order.push("capture");
      return id!;
    },
    createLead: async () => { throw new Error("replay cannot create"); },
    recordEvent: noEvent,
  });
  assert.equal(result.action, "skipped_already_processed");
  assert.deepEqual(order, ["capture"]);
});

test("new lead receives final parent result and original RingCentral arrival", async () => {
  const descriptor = call("call_log_sync");
  descriptor.finalCallLogResult = {
    result: "Missed", answered: true, callLogId: descriptor.callLogId, observedAt: new Date(),
  };
  const result = await ingestRingCentralQualifiedCall(descriptor, new Date(), {
    findProcessedCall: async () => null,
    resolveWriteMode: () => "create", assertIdentityIndexes: async () => undefined,
    classifyDuplicate: async () => ({ isDuplicate: false, reason: "unique", existingLeadId: null, windowDays: 90, matchCount: 0 }),
    createLead: async (input) => {
      assert.equal(input.ringcentral.start_time, descriptor.startTime);
      assert.equal(input.ringcentral.final_result, "Missed");
      assert.equal(input.ringcentral.final_result_answered, true);
      assert.equal(input.ringcentral.final_result_call_log_id, descriptor.callLogId);
      return { _id: { toString: () => "507f1f77bcf86cd799439011" } };
    },
    upsertProcessedCall: async () => undefined, recordEvent: noEvent,
  });
  assert.equal(result.action, "lead_created");
});

test("no billable Lead is created without the ledger's unique call identity indexes", async () => {
  let creates = 0;
  await assert.rejects(
    () =>
      ingestRingCentralQualifiedCall(call(), new Date(), {
        findProcessedCall: async () => null,
        resolveWriteMode: () => "create",
        assertIdentityIndexes: async () => {
          throw new Error("missing identity fence");
        },
        createLead: async () => {
          creates += 1;
          return { _id: { toString: () => "507f1f77bcf86cd799439011" } };
        },
        recordEvent: noEvent,
      }),
    /missing identity fence/,
  );
  assert.equal(creates, 0);
});
