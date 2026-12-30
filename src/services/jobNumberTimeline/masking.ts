const CONTACT_KEYS = new Set([
  "name",
  "first_name",
  "last_name",
  "display_name",
  "phone",
  "phone_number",
  "phone_raw",
  "normalized_phone",
  "email",
  "email_raw",
  "normalized_email",
  "to",
  "from",
  "body",
  "last_error",
  "spreadsheet_id",
  "contact",
  "display_money",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function redactTimelineValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactTimelineValue(item));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (CONTACT_KEYS.has(key)) continue;
    out[key] = redactTimelineValue(item);
  }
  return out;
}

export function maskName(value: string): string {
  const first = value.trim()[0];
  return first ? `${first}•••` : "";
}

export function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 4 ? `•••${digits.slice(-4)}` : "•••";
}

export function maskEmail(value: string): string {
  const [local, domain] = value.split("@");
  if (!domain || !local) return "•••";
  return `${local[0] ?? ""}•••@${domain}`;
}
