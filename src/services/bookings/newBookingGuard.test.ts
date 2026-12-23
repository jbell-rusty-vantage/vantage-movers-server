import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { BookedLead } from "../../models/BookedLead";
import { replayedFromSourceBooking } from "../domainCommands/existingWrites";
import { requiredJobNoOverrideReason } from "./bookedLeadFromSource.service";
import {
  assertLeadBookableForNewBooking,
  isBookingJobNumberDuplicateKey,
  NewBookingRefusedError,
} from "./newBookingGuard";

const BOOKING = "64c0f47e4d8b0e4444444444";
const OTHER = "64c0f47e4d8b0e9999999999";
const originalExists = BookedLead.exists as unknown;
const originalFindOne = BookedLead.findOne as unknown;

afterEach(() => {
  (BookedLead as any).exists = originalExists;
  (BookedLead as any).findOne = originalFindOne;
});

function stubBookings(input: { sameSubmission?: boolean; jobHolder?: string | null }) {
  (BookedLead as any).exists = () => ({ session: async () => (input.sameSubmission ? { _id: BOOKING } : null) });
  (BookedLead as any).findOne = () => {
    const chain = {
      session: () => chain,
      select: () => chain,
      lean: () => chain,
      exec: async () => (input.jobHolder ? { _id: input.jobHolder } : null),
    };
    return chain;
  };
}

test("Book lead commit rechecks: booked, cancelled, duplicate and taken job numbers refuse; same submission passes", async () => {
  const lead = (fields: Record<string, unknown>) => ({ _id: "64c0f47e4d8b0e6666666666", ...fields });
  const cases: Array<[string, Record<string, unknown>, { sameSubmission?: boolean; jobHolder?: string | null }, string | null, string | null]> = [
    ["open lead, free job", lead({}), { jobHolder: null }, null, null],
    ["already booked", lead({ booked: BOOKING }), {}, "lead_already_booked", BOOKING],
    ["booked by this submission (retry)", lead({ booked: BOOKING }), { sameSubmission: true }, null, null],
    ["cancelled (keeps booked)", lead({ booked: BOOKING, cancelled: "64c0f47e4d8b0e7777777777" }), {}, "lead_cancelled", BOOKING],
    ["duplicate", lead({ duplicate: true }), {}, "duplicate_lead", null],
    ["job held by another booking", lead({}), { jobHolder: OTHER }, "job_number_taken", OTHER],
  ];
  for (const [name, input, stub, reason, existing] of cases) {
    stubBookings(stub);
    const outcome = await assertLeadBookableForNewBooking({ lead: input as any, jobNo: " p123 ", submissionId: "sub-1" }).then(
      () => null,
      (error: unknown) => error,
    );
    if (reason === null) {
      assert.equal(outcome, null, name);
      continue;
    }
    assert.ok(outcome instanceof NewBookingRefusedError, name);
    assert.equal(outcome.statusCode, 409, name);
    assert.deepEqual(
      { reason: outcome.toHttpBody().reason, existing: outcome.toHttpBody().existing_booking_id },
      { reason, existing },
      name,
    );
  }
});

test("a duplicate job number from any booking create maps to a conflict, other duplicate keys do not", () => {
  const cases: Array<[unknown, boolean]> = [
    [{ code: 11000, keyPattern: { normalized_job_no: 1 }, message: `E11000 duplicate key error collection: x.${BookedLead.collection.collectionName} index: booked_lead_normalized_job_no_unique dup key: { normalized_job_no: "P1" }` }, true],
    [{ code: 11000, message: `E11000 duplicate key error collection: x.${BookedLead.collection.collectionName} index: normalized_job_no_1 dup key: { normalized_job_no: "P1" }` }, true],
    [{ code: 11000, keyPattern: { job_digits: 1 }, message: `E11000 duplicate key error collection: x.${BookedLead.collection.collectionName} index: booked_lead_job_digits_unique dup key: { job_digits: "5561881" }` }, true],
    [{ code: 11000, keyPattern: { normalized_job_no: 1 }, message: "E11000 duplicate key error collection: x.call_leads index: normalized_job_no_1 dup key" }, false],
    [{ code: 11000, keyPattern: { provider: 1, normalized_job_no: 1 }, message: "index: granot_record_link_active_job_unique dup key" }, false],
    [{ code: 11000, keyPattern: { idempotency_key: 1 } }, false],
    [{ code: 112 }, false],
    [null, false],
  ];
  assert.equal(BookedLead.collection.collectionName, "booked_leads", "the real collection name the message carries");
  for (const [error, expected] of cases) assert.equal(isBookingJobNumberDuplicateKey(error), expected, JSON.stringify(error));
});

test("a replayed Book lead returns the booking it created, with its reconciliation case when there is one", async () => {
  const replay = (caseId: string | null) =>
    replayedFromSourceBooking(
      { entity_refs: [{ model: "BookedLead", id: BOOKING }, { model: "FormLead", id: OTHER }], warnings: ["w"] },
      {
        populate: async (id) => ({ _id: id, total_binder_amount: 1850 }),
        findCaseId: async () => caseId,
      },
    );
  const linked = await replay(null);
  assert.equal(String(linked?.booking._id), BOOKING);
  assert.deepEqual([linked?.replayed, linked?.total_binder_amount, linked?.warnings, "reconciliation_case_id" in (linked ?? {})], [true, 1850, ["w"], false]);
  assert.equal((await replay("64c0f47e4d8b0e5555555555"))?.reconciliation_case_id, "64c0f47e4d8b0e5555555555");
  assert.equal(await replayedFromSourceBooking({ entity_refs: [], warnings: [] }), undefined);
});

test("Book lead: a job number different from the lead's needs a stored reason (Owner, 2026-12-17)", () => {
  const reason = "Granot merged the customer's two quotes";
  const cases: Array<[string, unknown, string | undefined, string | undefined, string | null]> = [
    ["same job, spacing and case", "p5562401", " P5562401 ", undefined, null],
    ["same job, reason dropped", "5562401", "5562401", reason, null],
    ["same job, only the prefix differs", "P5562401", "5562401", undefined, null],
    ["same digits inside a longer number", "P15562401", "5562401", undefined, "error"],
    ["lead has no job", undefined, "5562401", undefined, null],
    ["different job with reason", "5562401", "5562499", `  ${reason}  `, reason],
    ["different job, no reason", "5562401", "5562499", undefined, "error"],
  ];
  for (const [name, leadJob, bookingJob, given, expected] of cases) {
    if (expected === "error") {
      assert.throws(() => requiredJobNoOverrideReason(leadJob, bookingJob, given), /job_no_override_reason/, name);
    } else {
      assert.equal(requiredJobNoOverrideReason(leadJob, bookingJob, given) ?? null, expected, name);
    }
  }
});
