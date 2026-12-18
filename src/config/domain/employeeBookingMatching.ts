const ALLOWED_AUTO_MATCH_RULES = [
  "call_job_no_exact",
  "form_job_no_exact",
] as const;

export type EmployeeBookingAutoMatchRule =
  (typeof ALLOWED_AUTO_MATCH_RULES)[number];

export type EmployeeBookingMatchingConfig = {
  policyVersion: string;
  enabledRules: EmployeeBookingAutoMatchRule[];
};

// The previous deployment default included only one job rule, for calls.
// Recognize the full preset separately from an operator's restricted subset.
const retiredRules = new Set([
  "form_lid_exact",
  "form_contact_triple_exact",
  "form_email_phone_exact",
  "channel_phone_exact",
]);

function configuredJobRules(raw: string): EmployeeBookingAutoMatchRule[] {
  const rules = raw.toLowerCase().split(",").map((rule) => rule.trim()).filter(Boolean);
  const active = rules.filter((rule) => !retiredRules.has(rule));
  if (rules.length && !active.length) return [];
  if (
    active.length === 1 &&
    active[0] === "call_job_no_exact" &&
    [...retiredRules].every((rule) => rules.includes(rule))
  ) {
    return [...ALLOWED_AUTO_MATCH_RULES];
  }
  try {
    return parseEmployeeBookingAutoMatchRules(active.join(","));
  } catch {
    // Keep the booking and its policy snapshot, but never guess a link.
    console.warn("Invalid EMPLOYEE_BOOKING_AUTO_MATCH_RULES. Automatic attachment disabled.");
    return [];
  }
}

export function getEmployeeBookingMatchingConfig(): EmployeeBookingMatchingConfig {
  const policyVersion =
    process.env.EMPLOYEE_BOOKING_AUTO_MATCH_POLICY_VERSION?.trim() ||
    "exact-job-v1";
  const configuredRules =
    process.env.EMPLOYEE_BOOKING_AUTO_MATCH_RULES?.trim() ||
    ALLOWED_AUTO_MATCH_RULES.join(",");

  return {
    policyVersion,
    enabledRules: configuredJobRules(configuredRules),
  };
}

export function snapshotEmployeeBookingAutoMatchPolicy(): {
  auto_match_policy_version: string;
  enabled_auto_match_rules: EmployeeBookingAutoMatchRule[];
} {
  const config = getEmployeeBookingMatchingConfig();
  return {
    auto_match_policy_version: config.policyVersion,
    enabled_auto_match_rules: config.enabledRules,
  };
}

export function parseEmployeeBookingAutoMatchRules(
  raw: string,
): EmployeeBookingAutoMatchRule[] {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    throw new Error("EMPLOYEE_BOOKING_AUTO_MATCH_RULES is empty");
  }

  if (normalized === "none") {
    return [];
  }

  const seen = new Set<string>();
  const parsed = normalized
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      if (!ALLOWED_AUTO_MATCH_RULES.includes(value as EmployeeBookingAutoMatchRule)) {
        throw new Error(
          `Unknown employee auto-match rule "${value}" in EMPLOYEE_BOOKING_AUTO_MATCH_RULES`,
        );
      }
      if (seen.has(value)) {
        throw new Error(
          `Duplicate employee auto-match rule "${value}" in EMPLOYEE_BOOKING_AUTO_MATCH_RULES`,
        );
      }
      seen.add(value);
      return value as EmployeeBookingAutoMatchRule;
    });

  if (parsed.length === 0) {
    throw new Error("EMPLOYEE_BOOKING_AUTO_MATCH_RULES is empty");
  }

  return parsed;
}

export const EMPLOYEE_BOOKING_AUTO_MATCH_RULES = ALLOWED_AUTO_MATCH_RULES;
