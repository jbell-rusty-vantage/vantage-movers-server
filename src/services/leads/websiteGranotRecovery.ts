import mongoose from "mongoose";
import { getFormLeadSourceCompanyLabel, isTestMode } from "../../config/domain";
import { getFormLeadModel } from "../../models/FormLead";
import { normalizePhoneNumberForStorage } from "../../utils/phone";
import { logger } from "../../logger";
import { submitFormLeadToCrm } from "../crm";
import { deliverFormLead, deliveryEvidence, recordGranotIntent } from "../crm/formLeadDelivery";
import { normalizeLeadName } from "./leadName.service";
import { resolveLeadSourceAssignment } from "./leadSourceCompany";
import type { FormIntake } from "./formIntakeRecovery";

/**
 * Our own website forms, by the site each one reports: the four vantagemoves.com landing pages and
 * vantagehomemovers.com. This server is their only path to Granot, so each gets outage recovery.
 * WordPress, partner and Admin intakes do not.
 */
const WEBSITE_FORMS: ReadonlyMap<string, string> = new Map([
  ["vantagequotes.com", "main_site"],
  ["vantagemoves.com/top10", "top10_leads"],
  ["vantagequotes.com/tbm", "tbm_leads"],
  ["vantagequotes.com/tbm-primes", "tbm_prime_leads"],
  ["vantagehomemovers.com", "main_site"],
]);

export function isWebsiteIntake({ data, context }: FormIntake) {
  return context.actor.actor_type === "system" && context.provenance.origin === "vantage_admin" &&
    WEBSITE_FORMS.get(data.source_company_site ?? "") === data.source_company &&
    !data.wordpress_submission_key && !data.company_slug && !data.source_granularity_key && !data.ingestion_source;
}

function recoveryLead({ data, context }: FormIntake) {
  return new (getFormLeadModel())({
    ...normalizeLeadName(data), _id: new mongoose.Types.ObjectId(context.command_id),
    phone_number: normalizePhoneNumberForStorage(data.phone_number),
  });
}

export async function postWhileMongoOffline(intake: FormIntake) {
  if (!isWebsiteIntake(intake) || !intake.data.post_to_granot || isTestMode() ||
      process.env.VERCEL_ENV !== "production") return undefined;
  const result = await submitFormLeadToCrm(recoveryLead(intake), {
    companyLabel: getFormLeadSourceCompanyLabel(intake.data.source_company), offline: true,
  });
  return deliveryEvidence(result, 1);
}

/**
 * With Mongo reachable, send a form whose lead is not saved yet, through the same atomic claim as normal
 * ingestion. Returns the delivery status, or undefined when this form never asked for Granot.
 */
export async function sendRetainedForm(intake: FormIntake) {
  if (!isWebsiteIntake(intake) || !intake.data.post_to_granot) return undefined;
  const draft = recoveryLead(intake);
  const saved = await getFormLeadModel().findById(draft._id);
  const lead = saved ?? draft;
  await recordGranotIntent(lead);
  const label = saved?.crm_source_label_snapshot || await granotLabel(intake);
  return (await deliverFormLead(lead, label, { ignoreBackoff: true })).status;
}

/** The registry's label, or the page's own fixed label when the registry refuses or cannot answer. */
async function granotLabel({ data }: FormIntake) {
  try {
    const { resolution } = await resolveLeadSourceAssignment({
      value: data.source_company, channel: "form", source_site: data.source_company_site,
    });
    if (resolution.crm_label_snapshot) return resolution.crm_label_snapshot;
  } catch (error) {
    logger.error({ err: error, msg: "form_intake.granot_label_fallback", source_company: data.source_company });
  }
  return getFormLeadSourceCompanyLabel(data.source_company);
}
