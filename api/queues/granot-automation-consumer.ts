import { QueueClient } from "@vercel/queue";
import { GranotTimeoutRecoveryError } from "../../src/services/granotHttpCollector/errors";
import { logger } from "../../src/logger";
import { acknowledgeWhenCredentialsRejected } from "../../src/queueConsumerFailure";
import { isGranotAccessFailure } from "../../src/services/granotHttpCollector";
import { withSharedGranotSession } from "../../src/services/granotHttpCollector/estimatesInProcess";
import {
  continueGranotRuns,
  runGranotWorker,
} from "../../src/services/granotHttpCollector/runWorkflow";

const queue = new QueueClient();

/**
 * A wake-up starts another run while under this budget, all on one Granot login, then hands off to a
 * fresh wake-up. Before December 22, 2026 every run (about 142 per sweep) logged in separately.
 */
export const GRANOT_WAKEUP_BUDGET_MS = 90_000;

export async function consumeGranotAutomationWakeup(deps: {
  runWorker?: typeof runGranotWorker;
  continueRuns?: typeof continueGranotRuns;
  now?: () => number;
} = {}): Promise<void> {
  const runWorker = deps.runWorker ?? runGranotWorker;
  const now = deps.now ?? Date.now;
  await withSharedGranotSession(async () => {
    const started = now();
    let lastRunId: string | undefined;
    let runs = 0;
    for (;;) {
      const result = await runWorker();
      if (result.status === "retry_scheduled") return;
      if (!result.claimed && result.status === "lease_busy") {
        // Another callback owns the account-wide Granot session. It will publish
        // a continuation after its run, so this duplicate wake-up is safe to ACK.
        logger.info({ msg: "granot_automation.consumer.deferred", ...result });
        if (!lastRunId) return;
        break;
      }
      if (!result.claimed || !result.run_id) break;
      lastRunId = result.run_id;
      runs++;
      if (now() - started >= GRANOT_WAKEUP_BUDGET_MS) break;
    }
    const continuation = lastRunId
      ? await (deps.continueRuns ?? continueGranotRuns)(lastRunId)
      : { recoverable: false, queue_published: false };
    if (continuation.recoverable && !continuation.queue_published) {
      throw new Error("Granot automation continuation could not be queued");
    }
    logger.info({ msg: "granot_automation.consumer.completed", runs, last_run_id: lastRunId, continuation });
  });
}

export default queue.handleNodeCallback(async () => {
  try {
    await consumeGranotAutomationWakeup();
  } catch (error) {
    if (error instanceof GranotTimeoutRecoveryError) throw error;
    if (acknowledgeWhenCredentialsRejected("granot_automation", error)) return;
    if (isGranotAccessFailure(error)) {
      // A redelivery only spends another Granot login on the next queued run, about every
      // 30 seconds per message, which risks locking the account. The 5-minute heartbeat
      // retries, and the collection-deadline cron alarms while collection stays late.
      logger.error({ msg: "granot_automation.consumer.access_failure_acknowledged", err: error });
      return;
    }
    throw error;
  }
});
