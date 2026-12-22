import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyBookingCompare, type OwnerBookedRow, type OwnerRefundRow, type VantageBooking } from "./classify";
import { byStake, deriveConflicts, planConflicts, type ConflictDocument, type ConflictFacts } from "./conflicts";

// Synthetic people.
const own = (job: string, o: Partial<OwnerBookedRow> = {}): OwnerBookedRow =>
  ({ row: 10, job, book_date: "2026-09-10", agent: "Ann", customer: "Pat Doe", deposit: 500, binder: 500, source: "A Inbounds", ...o });
const book = (job: string, o: Partial<VantageBooking> = {}): VantageBooking =>
  ({ id: `b-${job}`, job_no: job, book_date: "2026-09-10", customer: "Pat Doe", deposit: 500, binder: 500, agents: ["Ann"], source: "A Inbounds", phone: "5550100001", ...o });
const refund = (job: string, amount: number): OwnerRefundRow => ({ row: 5, job, date: "2026-09-20", customer: "Pat Doe", amount, status: "Refunded" });
const derive = (owner: OwnerBookedRow[], vantage: VantageBooking[], extra: { refunds?: OwnerRefundRow[]; auto?: string[]; granot?: Array<{ job_no: string; source?: string; status?: string }> } = {}) =>
  deriveConflicts(classifyBookingCompare(
    { owner: { booked: owner, refunds: extra.refunds, auto: extra.auto?.map((job) => ({ row: 3, job, book_date: "2026-09-10", agent: "Ann", customer: "Pat Doe", deposit: 400 })) }, vantage, granot: extra.granot },
    { from: "2026-04-30", currentFrom: "2026-09-01" },
  ));
const brief = (found: ConflictFacts[]) => Object.fromEntries(found.map((c) => [c._id, `${c.severity} ${c.amount_at_stake} ${c.suggested_fix ? `${c.suggested_fix.action} ${JSON.stringify(c.suggested_fix.payload)}` : "-"}`]));

test("a Compare result becomes one conflict per job and kind, with the prefilled fix", () => {
  for (const [name, found, expected] of [
    ["agreeing sides and a book date within 3 days raise nothing", derive([own("5000001")], [book("5000001", { book_date: "2026-09-12" })]), {}],
    ["each kind on one job is its own conflict", derive([own("5000002", { deposit: 250, agent: "Bob" })], [book("5000002")]), {
      "5000002:money": 'money 250 update_amounts {"booking_id":"b-5000002","deposit_amount":250,"total_binder_amount":500}',
      "5000002:agent": 'check 500 update_agents {"booking_id":"b-5000002","agents":["Bob"]}',
    }],
    ["several payments never offer their sum as the deposit", derive([own("5000003"), own("5000003", { row: 11, book_date: "2026-09-15", deposit: 300, binder: 0 })], [book("5000003")]), {
      "5000003:money": "money 300 -",
    }],
    ["the same sale on another job absorbs owner-only and keeps its weight", derive([own("5000004", { customer: "Jill Spree" })], [book("5000005", { book_date: "2026-09-14", customer: "Jill Spree", deposit: 700 })]), {
      "5000004:same_sale_other_job": "money 500 -", "5000005:vantage_only": "money 700 -",
    }],
    ["the very same sale offers the Owner's job number", derive([own("P5000006")], [book("5000007")]), {
      "5000006:same_sale_other_job": 'check 500 change_job_number {"booking_id":"b-5000007","job_no":"P5000006"}',
    }],
    ["an Auto sale absorbs Vantage-only", derive([], [book("5000008")], { auto: ["5000008"] }), { "5000008:auto_sale": "money 500 -" }],
    ["a full refund offers the cancellation; a partial one is the Owner's question", derive([own("5000009"), own("5000010", { customer: "Al One" })], [book("5000009"), book("5000010", { customer: "Al One" })], { refunds: [refund("5000009", 500), refund("5000010", 100)] }), {
      "5000009:refund": 'money 500 record_cancellation {"booking_id":"b-5000009","cancel_date":"2026-09-20","refund_amount":500}',
      "5000010:refund": "money 400 -",
    }],
    ["a sale only marked refunded uses its deposit, never $0", derive([own("5000015", { refunded: "Refunded" }), own("5000016", { refunded: "Refunded", customer: "Al One" })], [book("5000015"), book("5000016", { customer: "Al One", cancellation: { date: "2026-09-20", refund_amount: 100 } })]), {
      "5000015:refund": 'money 500 record_cancellation {"booking_id":"b-5000015","cancel_date":null,"refund_amount":500}',
      "5000016:refund": 'money 400 update_refund {"booking_id":"b-5000016","refund_amount":500}',
    }],
    ["Granot decides the source; an Owner-sheet difference has nothing to fix here", derive([own("5000011"), own("5000012", { source: "B Forms", customer: "Bo Two" })], [book("5000011"), book("5000012", { customer: "Bo Two" })], { granot: [{ job_no: "5000011", source: "C Locals" }, { job_no: "5000012", source: "A Inbounds" }] }), {
      "5000011:source": 'check 500 apply_source {"booking_id":"b-5000011","source_label":"C Locals"}',
      "5000012:source": "info 0 -",
    }],
    ["an Owner-only sale is filed with its first payment", derive([own("5000013")], []), {
      "5000013:owner_only": 'money 500 file_booking {"job_no":"5000013","customer":"Pat Doe","book_date":"2026-09-10","deposit_amount":500,"agents":["Ann"],"source":"A Inbounds"}',
    }],
    ["filing takes a split sale whole, several payments' first, and mixed rows' none; the job number is cleaned", derive([
      own("p 5000017 p 5000017", { deposit: 250 }), own("5000017", { row: 11, agent: "Bob", deposit: 250 }),
      own("5000018", { customer: "Al One" }), own("5000018", { row: 11, customer: "Al One", book_date: "2026-09-15", deposit: 300 }),
      own("5000019", { customer: "Bo Two" }), own("5000019", { row: 11, customer: "Bo Two", deposit: 300 }), own("5000019", { row: 12, customer: "Bo Two", agent: "Bob" }),
    ], []).map((c) => ({ ...c, suggested_fix: { ...c.suggested_fix!, payload: { job: c.suggested_fix!.payload.job_no, deposit: c.suggested_fix!.payload.deposit_amount } } })), {
      "5000017:owner_only": 'money 500 file_booking {"job":"P5000017","deposit":500}',
      "5000018:owner_only": 'money 800 file_booking {"job":"5000018","deposit":500}',
      "5000019:owner_only": 'money 1300 file_booking {"job":"5000019","deposit":null}',
    }],
    ["an Owner-only job on Auto Deals is never filed as a booking", derive([own("5000014")], [], { auto: ["5000014"] }), { "5000014:owner_only": "money 500 -" }],
  ] as Array<[string, ConflictFacts[], Record<string, string>]>) assert.deepEqual(brief(found), expected, name);

  const [conflict] = derive([own("5000002", { deposit: 250 })], [book("5000002")]);
  assert.doesNotMatch(JSON.stringify(conflict), /5550100001/, "phone numbers stay out");
});

test("a run opens, refreshes, resolves and reopens; a decision holds until that kind's facts change", () => {
  const store = new Map<string, ConflictDocument>();
  let day = 0;
  const id = "5000002:money";
  const run = (found: ConflictFacts[]) => {
    const { inserts, replacements, counts } = planConflicts([...store.values()], found, { run_id: `r${++day}`, at: new Date(Date.UTC(2026, 11, day)) });
    for (const { expected_revision, document } of replacements) assert.equal(store.get(document._id)!.revision, expected_revision);
    for (const d of [...inserts, ...replacements.map((r) => r.document)]) store.set(d._id, d);
    const { opened, reopened, refreshed, resolved, unchanged } = counts;
    return [store.get(id)?.state, { opened, reopened, refreshed, resolved, unchanged }];
  };
  const none = { opened: 0, reopened: 0, refreshed: 0, resolved: 0, unchanged: 0 };
  const facts = (deposit: number, o: Partial<OwnerBookedRow> = {}) => derive([own("5000002", { deposit, ...o })], [book("5000002")]);
  const keepAsIs = () => {
    const d = store.get(id)!;
    store.set(id, { ...d, state: "dismissed", revision: d.revision + 1, dismissal: { fingerprint: d.fingerprint, at: new Date(0), by: { id: "o1", label: "Owner" }, note: null } });
  };

  assert.deepEqual(run(facts(250)), ["open", { ...none, opened: 1 }]);
  assert.deepEqual(run(facts(250)), ["open", { ...none, unchanged: 1 }]);
  assert.deepEqual(run(facts(250, { row: 11 })), ["open", { ...none, refreshed: 1 }], "a moved sheet row refreshes the sides");
  assert.deepEqual(run([]), ["resolved", { ...none, resolved: 1 }]);
  assert.deepEqual(run([]), ["resolved", none]);
  assert.deepEqual(run(facts(250)), ["open", { ...none, reopened: 1 }]);
  keepAsIs();
  assert.deepEqual(run(facts(250)), ["dismissed", { ...none, unchanged: 1 }]);
  assert.deepEqual(run(facts(250, { row: 12, agent: "Bob" }))[0], "dismissed", "another kind's facts and row numbers do not reopen it");
  assert.equal(store.get("5000002:agent")!.state, "open");
  assert.deepEqual(run([])[0], "resolved");
  assert.deepEqual(run(facts(250))[0], "dismissed", "the same facts coming back do not ask twice");
  assert.deepEqual(run(facts(200)), ["open", { ...none, reopened: 1, unchanged: 0 }]);
  const last = store.get(id)!;
  assert.deepEqual([last.dismissal, last.transitions.length, last.transitions.at(-1)!.reason], [null, 5, "facts_changed"]);

  const order = derive([own("5000020", { deposit: 100, binder: 100 }), own("5000021", { deposit: 499.5 }), own("5000022", { agent: "Bob" })], [book("5000020"), book("5000021"), book("5000022")]);
  assert.deepEqual(order.sort(byStake).map((c) => c._id), ["5000020:money", "5000022:agent", "5000021:money"]);
});
