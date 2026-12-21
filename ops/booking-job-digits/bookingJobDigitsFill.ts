/**
 * One-off: fill `BookedLead.job_digits` on existing bookings (B1b). Pure planning here; `cli.ts`
 * does the reads and writes. A digits collision stops the plan: two bookings would claim one job.
 */
import { createHash } from "node:crypto";
import { bookingJobDigits } from "../../src/services/bookings/bookingIdentity";

export type JobRow = { _id: string; job_no: string | null; job_digits: string | null };
export type JobDigitsPlan = {
  database: string;
  checksum: string;
  totals: { bookings: number; to_fill: number; already_filled: number; no_job_digits: number; collisions: number };
  items: Array<{ booking_id: string; job_no: string; job_digits: string }>;
  no_job_digits: Array<{ booking_id: string; job_no: string | null }>;
  collisions: Array<{ job_digits: string; bookings: Array<{ booking_id: string; job_no: string | null }> }>;
};

export function planJobDigitsFill(rows: JobRow[], database: string): JobDigitsPlan {
  const byDigits = new Map<string, JobRow[]>();
  const noDigits: JobDigitsPlan["no_job_digits"] = [];
  for (const row of rows) {
    const digits = bookingJobDigits(row.job_no);
    if (!digits) { noDigits.push({ booking_id: row._id, job_no: row.job_no }); continue; }
    byDigits.set(digits, [...(byDigits.get(digits) ?? []), row]);
  }
  const collisions: JobDigitsPlan["collisions"] = [];
  const items: JobDigitsPlan["items"] = [];
  for (const [digits, group] of [...byDigits].sort(([a], [b]) => a.localeCompare(b))) {
    if (group.length > 1) {
      collisions.push({ job_digits: digits, bookings: group.map((r) => ({ booking_id: r._id, job_no: r.job_no })) });
      continue;
    }
    if (group[0]!.job_digits !== digits) items.push({ booking_id: group[0]!._id, job_no: group[0]!.job_no!, job_digits: digits });
  }
  return {
    database,
    checksum: createHash("sha256").update(JSON.stringify(items)).digest("hex"),
    totals: {
      bookings: rows.length,
      to_fill: items.length,
      already_filled: rows.length - noDigits.length - items.length - collisions.reduce((n, c) => n + c.bookings.length, 0),
      no_job_digits: noDigits.length,
      collisions: collisions.length,
    },
    items,
    no_job_digits: noDigits,
    collisions,
  };
}
