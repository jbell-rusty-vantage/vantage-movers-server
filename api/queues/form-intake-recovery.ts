import { QueueClient } from "@vercel/queue";
import { isTestMode } from "../../src/config/domain";
import { consumeFormRecovery, type FormRecoveryMessage } from "../../src/services/leads/formIntakeRecovery";

// Unlike a wake-up, this is a durable copy of the submission. Throw on a failed handoff.
export default new QueueClient().handleNodeCallback<FormRecoveryMessage>(async (message) => {
  if (process.env.VERCEL_ENV !== "production" || isTestMode()) throw new Error("Wrong recovery environment");
  await consumeFormRecovery(message);
});
