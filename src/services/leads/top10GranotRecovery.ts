import mongoose from "mongoose";
import { getFormLeadSourceCompanyLabel, isTestMode } from "../../config/domain";
import { getFormLeadModel } from "../../models/FormLead";
import { normalizePhoneNumberForStorage } from "../../utils/phone";
import { toFloridaTimestamp } from "../../utils/easternTime";
import { submitFormLeadToCrm } from "../crm";
import { deliverFormLead, deliveryEvidence, recordGranotIntent } from "../crm/formLeadDelivery";
import { normalizeLeadName } from "./leadName.service";
import { resolveLeadSourceAssignment } from "./leadSourceCompany";
import { findDuplicateFormLeadMatch } from "./duplicateLead.service";
import type { FormIntake } from "./formIntakeRecovery";

export function isTop10WebsiteIntake({ data, context }: FormIntake) {
  return context.actor.actor_type === "system" && context.provenance.origin === "vantage_admin" &&
    data.source_company === "top10_leads" && data.source_company_site === "vantagemoves.com/top10" &&
    !data.wordpress_submission_key && !data.company_slug && !data.source_granularity_key && !data.ingestion_source;
}

function recoveryLead({ data, context }: FormIntake) {
  return new (getFormLeadModel())({
    ...normalizeLeadName(data), _id: new mongoose.Types.ObjectId(context.command_id),
    phone_number: normalizePhoneNumberForStorage(data.phone_number),
  });
}

export async function postTop10WhileMongoOffline(intake: FormIntake) {
  if (!isTop10WebsiteIntake(intake) || !intake.data.post_to_granot || isTestMode() ||
      process.env.VERCEL_ENV !== "production") return undefined;
  const result = await submitFormLeadToCrm(recoveryLead(intake), {
    companyLabel: getFormLeadSourceCompanyLabel("top10_leads"), offline: true,
  });
  return deliveryEvidence(result, 1);
}

/** With Mongo reachable, use the live registry, duplicate policy and the same atomic claim as normal ingestion. */
export async function sendRetainedTop10(intake: FormIntake) {
  if (!isTop10WebsiteIntake(intake) || !intake.data.post_to_granot) return;
  const lead = recoveryLead(intake);
  const existing = await getFormLeadModel().findById(lead._id);
  if (existing) {
    if (existing.post_to_granot && !existing.duplicate) {
      await deliverFormLead(existing, existing.crm_source_label_snapshot ?? "");
    }
    return;
  }
  const { assignment, resolution } = await resolveLeadSourceAssignment({
    value: intake.data.source_company, channel: "form", source_site: intake.data.source_company_site,
  });
  const match = await findDuplicateFormLeadMatch({
    sourceCompany: assignment.source_company, leadSourceCompany: assignment.lead_source_company,
    sourceGranularityId: assignment.source_granularity_id,
  }, lead.phone_number, lead.email, toFloridaTimestamp(intake.data.timestamp));
  if (match.duplicate) return;
  await recordGranotIntent(lead);
  await deliverFormLead(lead, resolution.crm_label_snapshot);
}
