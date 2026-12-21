import assert from "node:assert/strict";
import test from "node:test";
import { bookingJobDigits } from "./bookingIdentity";

test("bookingJobDigits makes a prefixed and a bare job number one key", () => {
  const cases: Array<[string | null, string | undefined]> = [
    ["P5561881", "5561881"],
    ["5561881", "5561881"],
    [" p5561881 ", "5561881"],
    ["AT5564421", "5564421"],
    ["Jonathon Fischer", undefined],
    ["", undefined],
    [null, undefined],
  ];
  for (const [input, expected] of cases) assert.equal(bookingJobDigits(input), expected, String(input));
});
