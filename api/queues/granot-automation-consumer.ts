import { QueueClient } from "@vercel/queue";
import { GranotTimeoutRecoveryError } from "../../src/services/granotHttpCollector/errors";
import { logger } from "../../src/logger";
import { acknowledgeWhenCredentialsRejected } from "../../src/queueConsumerFailure";
import { isGranotAccessFailure } from "../../src/services/granotHttpCollector";
import {
  continueGranotRuns,
  runGranotWorker,
} from "../../src/services/granotHttpCollector/runWorkflow";

const queue = new QueueClient();

async function consumeGranotAutomationWakeup(): Promise<void> {
  const result = await runGranotWorker();
  if (result.status === "retry_scheduled") return;
  if (!result.claimed && result.status === "lease_busy") {
    // Another callback owns the account-wide Granot session. It will publish
    // a continuation after its run, so this duplicate wake-up is safe to ACK.
    logger.info({ msg: "granot_automation.consumer.deferred", ...result });
    return;
  }
  const continuation = result.claimed && result.run_id
    ? await continueGranotRuns(result.run_id)
    : { recoverable: false, queue_published: false };
  if (continuation.recoverable && !continuation.queue_published) {
    throw new Error("Granot automation continuation could not be queued");
  }
  logger.info({
    msg: "granot_automation.consumer.completed",
    ...result,
    continuation,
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
