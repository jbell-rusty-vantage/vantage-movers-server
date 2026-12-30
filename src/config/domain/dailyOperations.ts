import { isTestMode, isVantageTestRunner } from "./runtime";

/** Daily Operations collection names and environment label. Env reads happen at call time. */

export type DailyOperationsCollectionKey = "events" | "days" | "read_views";

export type DailyOperationsCollectionNames = Record<
  DailyOperationsCollectionKey,
  string
>;

export const DAILY_OPERATIONS_PRODUCTION_COLLECTIONS = {
  events: "daily_operations_events",
  days: "daily_operations_days",
  read_views: "daily_operations_read_views",
} as const satisfies DailyOperationsCollectionNames;

export const DAILY_OPERATIONS_TEST_COLLECTIONS = {
  events: "test_daily_operations_events",
  days: "test_daily_operations_days",
  read_views: "test_daily_operations_read_views",
} as const satisfies DailyOperationsCollectionNames;

export type DailyOperationsEnv = "production" | "preview" | "local";

export function getDailyOperationsEnv(): DailyOperationsEnv {
  const vercelEnv = process.env.VERCEL_ENV?.trim();
  if (vercelEnv === "production" || vercelEnv === "preview") {
    return vercelEnv;
  }
  return "local";
}

export function getDailyOperationsCollectionNames(): DailyOperationsCollectionNames {
  if (isVantageTestRunner() || isTestMode()) {
    return DAILY_OPERATIONS_TEST_COLLECTIONS;
  }
  return DAILY_OPERATIONS_PRODUCTION_COLLECTIONS;
}

export function getDailyOperationsCollectionName(
  key: DailyOperationsCollectionKey,
): string {
  return getDailyOperationsCollectionNames()[key];
}
