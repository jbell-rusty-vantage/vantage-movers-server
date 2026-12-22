import assert from "node:assert/strict";
import { test } from "node:test";
import { consumeGranotAutomationWakeup, GRANOT_WAKEUP_BUDGET_MS } from "./granot-automation-consumer";

test("a wake-up works runs back to back on one login until its budget, then continues once", async () => {
  for (const [label, outcomes, elapsedPerRun, workerCalls, continuedFromExpected] of [
    ["drains the queue", ["r1", "r2", "none"], 1_000, 3, "r2"],
    ["stops at the budget", ["r1", "r2", "r3", "r4"], GRANOT_WAKEUP_BUDGET_MS / 2, 2, "r2"],
    ["nothing to do", ["none"], 1_000, 1, null],
    ["another wake-up holds the lease", ["busy"], 1_000, 1, null],
    ["a timeout retry is already queued", ["r1", "retry"], 1_000, 2, null],
  ] as const) {
    let clock = 0, calls = 0;
    let continuedFrom: string | null = null;
    await consumeGranotAutomationWakeup({
      now: () => clock,
      runWorker: async () => {
        const outcome = outcomes[calls++];
        clock += elapsedPerRun;
        if (outcome === "none") return { claimed: false };
        if (outcome === "busy") return { claimed: false, status: "lease_busy" };
        if (outcome === "retry") return { claimed: true, run_id: "r2", status: "retry_scheduled" };
        return { claimed: true, run_id: outcome, status: "completed" };
      },
      continueRuns: async (runId) => { continuedFrom = runId; return { recoverable: false, queue_published: false }; },
    });
    assert.equal(calls, workerCalls, label);
    assert.equal(continuedFrom, continuedFromExpected, label);
  }
});
