import type { Document } from "mongodb";

/** Every command a read-only production tool may put on the wire. */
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

/** Throws when a pipeline (including nested `$facet`/`$lookup`/`$unionWith` pipelines) can write. */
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
