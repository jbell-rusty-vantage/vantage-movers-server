import type { Document } from "mongodb";

/**
 * Keeps operator scripts read-only against production MongoDB. Anything not listed here is refused,
 * so a new driver command stays blocked until someone decides it only reads.
 */
const READ_COMMANDS = new Set([
  "aggregate",
  "count",
  "distinct",
  "find",
  "getMore",
  "killCursors",
  "listDatabases",
  "listCollections",
  "listIndexes",
  "dbStats",
  "collStats",
  "hello",
  "isMaster",
  "ismaster",
  "ping",
  "buildInfo",
  "endSessions",
  "saslStart",
  "saslContinue",
  "authenticate",
]);

/** Throws when a pipeline can write, including inside nested `$facet`, `$lookup` and `$unionWith` pipelines. */
export function assertReadOnlyPipeline(pipeline: unknown): void {
  if (Array.isArray(pipeline)) return pipeline.forEach(assertReadOnlyPipeline);
  if (!pipeline || typeof pipeline !== "object") return;
  for (const [key, value] of Object.entries(pipeline)) {
    if (key === "$out" || key === "$merge") throw new Error(`write stage ${key} refused by the read-only guard`);
    assertReadOnlyPipeline(value);
  }
}

export function isReadCommand(name: string, command: Document): boolean {
  if (!READ_COMMANDS.has(name)) return false;
  if (name !== "aggregate") return true;
  try {
    assertReadOnlyPipeline(command.pipeline);
    return true;
  } catch {
    return false;
  }
}
