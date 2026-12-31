import dns from "node:dns";
import mongoose, { type ClientSession } from "mongoose";
import { MONGO_DATABASE_NAME } from "./config/domain";
import { getMongoDatabaseName } from "./config/domain/runtime";
import { ServiceUnavailableError } from "./services/errors";
import { logger } from "./logger";
import { saveSheetSyncAttemptGuard } from "./services/sheetSync/saveSheetSyncCollector";

interface MongooseCache {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
}

/**
 * Connection options tuned for a serverless (Vercel) deployment talking to
 * Atlas.
 *
 * The driver default `maxPoolSize` is 100 *per isolate*. Under load Vercel
 * spins up many isolates, so the default lets a single burst open hundreds of
 * connections and blow past Atlas connection/rate caps -- on shared tiers the
 * proxy then aborts new TLS handshakes with `tlsv1 alert internal error`
 * (SSL alert 80). A small pool keeps our footprint bounded; `maxIdleTimeMS`
 * lets idle sockets close so paused isolates free Atlas slots; the short
 * `serverSelectionTimeoutMS` fails fast (and within the function budget)
 * instead of hanging, so a retry can run.
 */
const MONGO_CONNECT_OPTIONS = {
  dbName: MONGO_DATABASE_NAME,
  maxPoolSize: 5,
  minPoolSize: 0,
  maxIdleTimeMS: 60_000,
  serverSelectionTimeoutMS: 5_000,
  socketTimeoutMS: 45_000,
} as Parameters<typeof mongoose.connect>[1];

/** `maxPoolSize` is the number of live streams one isolate can serve at once. */
export const LIVE_STREAM_CLIENT_OPTIONS = {
  maxPoolSize: 50,
  minPoolSize: 0,
  maxIdleTimeMS: 60_000,
  serverSelectionTimeoutMS: 5_000,
  socketTimeoutMS: 45_000,
} as const;

/** How many times to (re)attempt the initial connection per cold isolate. */
const MAX_CONNECT_ATTEMPTS = 2;

declare global {
  var __mongooseCache: MongooseCache | undefined;
  var __mongoLiveStreamClient: mongoose.mongo.MongoClient | undefined;
}

function getCache(): MongooseCache {
  if (!global.__mongooseCache) {
    global.__mongooseCache = { conn: null, promise: null };
  }
  return global.__mongooseCache;
}

/** Reuses one connection per serverless isolate (avoids exhausting Atlas connections). */
export async function connectMongo(): Promise<void> {
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) {
    throw new Error("MONGO_URI is not set");
  }

  const cache = getCache();
  if (cache.conn && mongoose.connection.readyState === 1) {
    return;
  }

  if (!cache.promise) {
    configureMongoDnsServers();
    cache.promise = connectWithRetry(uri).catch((error) => {
      // Reset so the next request retries the connection instead of
      // reusing a rejected promise for the life of the isolate.
      cache.promise = null;
      // Connection failures (Atlas TLS handshake aborts, server
      // selection timeouts, DNS/network errors) are transient and
      // safely retryable -- surface them as a 503 with a clean public
      // message while preserving the raw driver/OpenSSL text for logs.
      throw new ServiceUnavailableError(
        "Database temporarily unavailable. Please retry shortly.",
        {
          internalMessage:
            error instanceof Error ? error.message : String(error),
          cause: error,
          metadata: { dependency: "mongodb" },
        },
      );
    });
  }

  await cache.promise;
  cache.conn = mongoose;
}

/**
 * The database live streams (SSE) watch, on connections of their own.
 *
 * An open change stream occupies one connection almost all the time, because it waits on the server for
 * the next change. On the shared pool, five open Desks took all five connections and every other request
 * on that instance queued behind them. Sockets open only as streams need them.
 */
export function liveStreamDatabase(): mongoose.mongo.Db {
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) throw new Error("MONGO_URI is not set");
  if (!global.__mongoLiveStreamClient) {
    configureMongoDnsServers();
    global.__mongoLiveStreamClient = new mongoose.mongo.MongoClient(uri, LIVE_STREAM_CLIENT_OPTIONS);
  }
  return global.__mongoLiveStreamClient.db(getMongoDatabaseName());
}

/**
 * Runs `fn` inside a MongoDB multi-document transaction (Atlas replica set).
 *
 * `session.withTransaction` transparently retries the callback on transient
 * transaction / commit-unknown errors, so `fn` MUST be idempotent and must not
 * perform external side effects (Google Sheets calls, queue publishing, CRM
 * HTTP). Keep those after the returned promise resolves. The callback's return
 * value from the committed attempt is propagated to the caller.
 */
export async function withTransaction<T>(
  fn: (session: ClientSession) => Promise<T>,
): Promise<T> {
  await connectMongo();
  const session = await mongoose.connection.startSession();
  try {
    let result: T | undefined;
    let assigned = false;
    // Each attempt, and a failed transaction, puts the save receipt back to how it was before the
    // transaction: an aborted attempt's outbox jobs never committed.
    const beginAttempt = saveSheetSyncAttemptGuard();
    try {
      await session.withTransaction(async () => {
        beginAttempt();
        result = await fn(session);
        assigned = true;
      });
    } catch (error) {
      // Nothing committed: a caller that turns this error into an answer (e.g. an idempotent replay)
      // must not name the failed attempt's jobs.
      beginAttempt();
      throw error;
    }
    if (!assigned) {
      // Should be unreachable: withTransaction throws on failure.
      throw new Error("Transaction completed without producing a result");
    }
    return result as T;
  } finally {
    await session.endSession();
  }
}

/**
 * Attempts the initial connection, retrying once on transient connection
 * errors (e.g. an Atlas proxy TLS hiccup) since an immediate second attempt
 * frequently succeeds. Non-transient failures (bad URI, auth) fail fast.
 */
async function connectWithRetry(uri: string): Promise<typeof mongoose> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt++) {
    try {
      return await mongoose.connect(uri, MONGO_CONNECT_OPTIONS);
    } catch (error) {
      lastError = error;
      const isLastAttempt = attempt === MAX_CONNECT_ATTEMPTS;
      if (isLastAttempt || !isTransientConnectionError(error)) {
        break;
      }
      const delayMs = 250 * attempt;
      logger.warn({
        msg: "mongo.connect.retry",
        attempt,
        nextAttemptInMs: delayMs,
        error: error instanceof Error ? error.message : String(error),
      });
      await delay(delayMs);
    }
  }
  throw lastError;
}

/**
 * Transient = the connection/handshake itself failed and an immediate retry
 * is worthwhile. Matches Mongo network/server-selection errors and the
 * underlying TLS/socket failure signatures (incl. the Atlas `SSL alert 80`).
 */
function isTransientConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const name = error.name;
  if (
    name === "MongooseServerSelectionError" ||
    name === "MongoServerSelectionError" ||
    name === "MongoNetworkError" ||
    name === "MongoNetworkTimeoutError"
  ) {
    return true;
  }
  const message = error.message.toLowerCase();
  return (
    message.includes("ssl") ||
    message.includes("tls") ||
    message.includes("econnreset") ||
    message.includes("econnrefused") ||
    message.includes("etimedout") ||
    message.includes("server selection")
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let loggedDnsServers = false;

function shouldUseLocalMongoDnsServers(): boolean {
  return process.env.VERCEL !== "1" && process.env.NODE_ENV !== "production";
}

export function configureMongoDnsServers(): void {
  if (!shouldUseLocalMongoDnsServers()) {
    return;
  }

  const servers = process.env.MONGO_DNS_SERVERS?.split(",")
    .map((server) => server.trim())
    .filter(Boolean);
  if (!servers?.length) {
    return;
  }

  dns.setServers(servers);
  if (!loggedDnsServers) {
    loggedDnsServers = true;
    logger.info({
      msg: "mongo.dns.servers_configured",
      servers,
    });
  }
}
