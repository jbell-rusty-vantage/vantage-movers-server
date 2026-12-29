import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DAILY_OPERATIONS_PRODUCTION_COLLECTIONS,
  DAILY_OPERATIONS_TEST_COLLECTIONS,
  getDailyOperationsCollectionName,
  getDailyOperationsCollectionNames,
} from "./dailyOperations";

test("collection names use the test prefix in the test runner", () => {
  assert.deepEqual(getDailyOperationsCollectionNames(), {
    events: "test_daily_operations_events",
    days: "test_daily_operations_days",
    read_views: "test_daily_operations_read_views",
  });
  assert.equal(
    getDailyOperationsCollectionName("events"),
    DAILY_OPERATIONS_TEST_COLLECTIONS.events,
  );
  assert.equal(
    getDailyOperationsCollectionName("days"),
    DAILY_OPERATIONS_TEST_COLLECTIONS.days,
  );
  assert.equal(
    DAILY_OPERATIONS_PRODUCTION_COLLECTIONS.events,
    "daily_operations_events",
  );
  assert.equal(
    DAILY_OPERATIONS_PRODUCTION_COLLECTIONS.days,
    "daily_operations_days",
  );
});
