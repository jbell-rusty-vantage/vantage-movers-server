import assert from "node:assert/strict";
import test from "node:test";
import { planJobDigitsFill } from "./bookingJobDigitsFill";

test("planJobDigitsFill fills missing digits, leaves blanks out and stops on collisions", () => {
  const plan = planJobDigitsFill([
    { _id: "a", job_no: "P5561881", job_digits: null },
    { _id: "b", job_no: "5569167", job_digits: "5569167" },
    { _id: "c", job_no: "Jonathon Fischer", job_digits: null },
    { _id: "d", job_no: "P5563665", job_digits: null },
    { _id: "e", job_no: "5563665", job_digits: null },
  ], "db");
  assert.deepEqual(plan.items, [{ booking_id: "a", job_no: "P5561881", job_digits: "5561881" }]);
  assert.deepEqual(plan.no_job_digits, [{ booking_id: "c", job_no: "Jonathon Fischer" }]);
  assert.deepEqual(plan.collisions.map((c) => c.job_digits), ["5563665"]);
  assert.deepEqual(plan.totals, { bookings: 5, to_fill: 1, already_filled: 1, no_job_digits: 1, collisions: 1 });
});
