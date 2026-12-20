import { jobNumbersEquivalent } from "../bookings/bookingIdentity";
import {
  CALL_LEAD_CONTACT_EMAIL_PATHS, CALL_LEAD_CONTACT_NAME_PATHS, CALL_LEAD_CONTACT_PHONE_PATHS,
  FORM_LEAD_CONTACT_EMAIL_PATHS, FORM_LEAD_CONTACT_NAME_PATHS, FORM_LEAD_CONTACT_PHONE_PATHS,
  escapeRegex,
} from "../search/leadBrowseShared";
import type { LeadModel } from "./types";

function jobDigits(text: string) {
  return /^#?\s*(?:P|RF|DT|AT)?\s*(\d{7})$/i.exec(text)?.[1];
}

function phoneDigits(text: string) {
  if (!/^[+()\s.\d-]+$/.test(text)) return undefined;
  const digits = text.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return digits.length === 10 ? digits : undefined;
}

function nameParts(text: string) {
  if (!/^[\p{L}\p{M}\s.'’/,&-]+$/u.test(text)) return [];
  const parts = text.toLowerCase().split(/[\s/,&.-]+/).filter(Boolean);
  return parts.length <= 6 ? [...new Set(parts)] : [];
}

/** Explicit Owner searches only. Keep each multi-word name within one version of the contact. */
export function candidateSearchOr(model: LeadModel, text: string): Record<string, unknown>[] {
  const form = model === "FormLead";
  const names = form ? FORM_LEAD_CONTACT_NAME_PATHS : CALL_LEAD_CONTACT_NAME_PATHS;
  const emails = form ? FORM_LEAD_CONTACT_EMAIL_PATHS : CALL_LEAD_CONTACT_EMAIL_PATHS;
  const phones = form ? FORM_LEAD_CONTACT_PHONE_PATHS : CALL_LEAD_CONTACT_PHONE_PATHS;
  const literal = new RegExp(escapeRegex(text), "i");
  const job = jobDigits(text);
  const phone = phoneDigits(text);
  const byPhone = phone ? new RegExp(phone.split("").join("[ ().+-]{0,4}")) : literal;
  const clauses: Record<string, unknown>[] = [
    ...[...names, ...emails, "ref_no", ...(form ? ["lid", "normalized_lid"] : [])].map(path => ({ [path]: literal })),
    ...phones.map(path => ({ [path]: byPhone })),
    ...["job_no", "normalized_job_no"].map(path => ({ [path]: job ? new RegExp(job) : literal })),
  ];
  const parts = nameParts(text);
  if (parts.length > 1) {
    for (const prefix of ["", "ingested_contact_snapshot.", "granot_contact_snapshot."]) {
      const fields = names.filter(path => prefix ? path.startsWith(prefix) : !path.includes("."));
      clauses.push({ $and: parts.map(part => ({
        $or: fields.map(path => ({ [path]: new RegExp(escapeRegex(part), "i") })),
      })) });
    }
  }
  return clauses;
}

/** Resolve an alias only to the suggestion already saved on this case. Never generate a new identity match. */
export function matchesCaseSearch(
  text: string,
  job: string,
  contact?: { name?: string; phone_number?: string; email?: string },
) {
  const digits = jobDigits(text);
  if (digits) return jobNumbersEquivalent(digits, job);
  const phone = phoneDigits(text);
  if (phone) return phone === phoneDigits(contact?.phone_number ?? "");
  if (text.includes("@")) return text.toLowerCase() === contact?.email?.toLowerCase();
  const parts = nameParts(text);
  const name = contact?.name?.toLowerCase() ?? "";
  return parts.length > 0 && parts.every(part => part.length >= 2 && name.includes(part));
}
