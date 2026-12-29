import {
  runExistingCreateCallLead,
  runExistingCreateFormLead,
  runExistingUpdateSourceOwnedLead,
} from "./existingWrites";
import type {
  CanonicalCommandContext,
  CompatibilityCanonicalCommandResult,
} from "./types";

export async function createFormLead(input: {
  data: unknown;
  context: CanonicalCommandContext;
}): Promise<CompatibilityCanonicalCommandResult> {
  return (await runExistingCreateFormLead(input)).command;
}

export async function createCallLead(input: {
  data: unknown;
  context: CanonicalCommandContext;
}): Promise<CompatibilityCanonicalCommandResult> {
  return (await runExistingCreateCallLead(input)).command;
}

export async function updateSourceOwnedLead(input: {
  lead_model: "FormLead" | "CallLead";
  lead_id: string;
  patch: Record<string, unknown>;
  context: CanonicalCommandContext;
}): Promise<CompatibilityCanonicalCommandResult> {
  return (await runExistingUpdateSourceOwnedLead(input)).command;
}
