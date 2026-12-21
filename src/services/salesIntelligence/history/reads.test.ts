import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { changePage, changeQuery } from "./changePage";
import { serialize } from "./reads";

test("serialize redacts every string, stringifies ids and dates and drops buffers", () => {
  const id = new mongoose.Types.ObjectId();
  assert.deepEqual(serialize({ id, at: new Date("2026-10-01T00:00:00.000Z"), note: "write pat@example.com", raw: Buffer.from("x"), list: ["a"] }), {
    id: String(id), at: "2026-10-01T00:00:00.000Z", note: "write [REDACTED:EMAIL]", raw: null, list: ["a"],
  });
});

test("history seek pages bind the lead, break timestamp ties by descending ObjectId and stop without a phantom cursor", () => {
  const lead = { model: "CallLead" as const, id: "a".repeat(24) };
  const rows = [3, 2, 1].map(i => ({ _id: new mongoose.Types.ObjectId(String(i).repeat(24)), applied_at: new Date(123456) }));
  assert.equal(changeQuery(lead).limit, 50);
  const first = changePage(lead, 2, rows);
  const cursor = first.change_page.next_cursor!;
  assert.match(cursor, /^[\w-]+$/);
  assert.deepEqual(first.changes, rows.slice(0, 2));
  const query = changeQuery({ ...lead, change_cursor: cursor, change_limit: 1 });
  assert.deepEqual(query.sort, { applied_at: -1, _id: -1 });
  assert.deepEqual(query.filter.$or, [
    { applied_at: { $lt: rows[1].applied_at } },
    { applied_at: rows[1].applied_at, _id: { $lt: rows[1]._id } },
  ]);
  for (const invalid of [{ ...lead, id: "b".repeat(24) }, { ...lead, model: "FormLead" as const }]) {
    assert.throws(() => changeQuery({ ...invalid, change_cursor: cursor }));
  }
  for (const n of [0, 1]) assert.deepEqual(changePage(lead, 1, rows.slice(0, n)).change_page,
    { limit: 1, returned: n, has_more: false, next_cursor: null });
});
