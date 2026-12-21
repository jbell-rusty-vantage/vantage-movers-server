import type { FormLeadDocument } from "../../models/FormLead";
import { logger } from "../../logger";
import { recordCrmFailedDailyOperationsFact } from "../dailyOperations/recordDomainFacts";
import {
  CRM_FORM_LEAD_ENDPOINT,
  crmEndpointForLog,
  isFormLeadCrmPostingEnabled,
} from "./crmConfig";
import {
  buildCrmFormLeadPayload,
  encodeCrmFormBody,
  summarizeCrmPayloadForLog,
} from "./formLeadPayload";
import type { CrmFormLeadPayload, CrmSubmitResult } from "./types";

/**
 * Submits a `FormLead` to the Granot CRM lead gateway.
 *
 * Behavior preserved from the original `crm.service.ts`:
 *   - Always returns a `CrmSubmitResult` (never throws).
 *   - On network errors, sets `ok: false`, `status: 0`, `error` to the
 *     error message, and returns the constructed payload so callers
 *     can still persist what was attempted.
 *   - On HTTP errors (4xx/5xx), sets `ok: false` and returns the
 *     `responseText` from Granot for audit.
 *
 * Logging notes (Vercel-safe):
 *   - The endpoint URL has CRM credentials in its query string; we
 *     log only `crmEndpointForLog()` which redacts them.
 *   - The CRM payload contains customer PII (name/email/phone); we
 *     log only `summarizeCrmPayloadForLog()` which masks it.
 */
export async function submitFormLeadToCrm(
  lead: FormLeadDocument,
  options: { companyLabel?: string; offline?: boolean } = {},
): Promise<CrmSubmitResult> {
  const payload: CrmFormLeadPayload = buildCrmFormLeadPayload(
    lead,
    options.companyLabel,
  );
  const leadId = lead._id.toString();
  if (!isFormLeadCrmPostingEnabled()) {
    return { ok: true, status: 0, responseText: "", payload };
  }
  const payloadSummary = summarizeCrmPayloadForLog(payload);
  const safeEndpoint = crmEndpointForLog();
  const companyLabel = options.companyLabel ?? payload.label;
  const sourceCompany = lead.source_company as string;

  logger.info({
    msg: "crm.form_lead.submit.started",
    workflow: "crm_submit",
    leadId,
    source_company: sourceCompany,
    company_label: companyLabel,
    endpoint: safeEndpoint,
    payload: payloadSummary,
  });

  try {
    const response = await fetch(CRM_FORM_LEAD_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: encodeCrmFormBody(payload),
      signal: AbortSignal.timeout(12_000),
      redirect: "error",
    });

    const responseText = await response.text();
    // The gateway can return HTTP 200 with an application-level refusal.
    const receipt = responseText.trim().split(",");
    const ok = response.ok && (receipt.length >= 3
      ? receipt[1]?.trim() === "0" && receipt[2]?.trim().toUpperCase() === "OK"
      : responseText.trim().toUpperCase() === "OK");

    logger[ok ? "info" : "error"]({
      msg: ok
        ? "crm.form_lead.submit.completed"
        : "crm.form_lead.submit.http_error",
      workflow: "crm_submit",
      leadId,
      source_company: sourceCompany,
      company_label: companyLabel,
      endpoint: safeEndpoint,
      status: response.status,
      ...(ok ? {} : { error_code: `crm_http_${response.status}` }),
      responseText,
    });

    if (!ok && !options.offline) {
      await recordCrmFailedDailyOperationsFact({
        leadId,
        leadModel: "FormLead",
        customer_name: lead.name,
        phone: lead.phone_number,
        source_company: sourceCompany,
        detail: `crm_http_${response.status}`,
      });
    }

    return {
      ok,
      status: response.status,
      responseText,
      payload,
      safeToRetry: response.status === 429,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown CRM error";
    logger.error(
      {
        err: error,
        msg: "crm.form_lead.submit.failed",
        workflow: "crm_submit",
        leadId,
        source_company: sourceCompany,
        company_label: companyLabel,
        endpoint: safeEndpoint,
      },
      "CRM form lead submission failed",
    );

    if (!options.offline) await recordCrmFailedDailyOperationsFact({
      leadId,
      leadModel: "FormLead",
      customer_name: lead.name,
      phone: lead.phone_number,
      source_company: sourceCompany,
      detail: message,
    });

    return {
      ok: false,
      status: 0,
      responseText: "",
      payload,
      error: message,
      safeToRetry: connectionNeverOpened(error),
    };
  }
}

function connectionNeverOpened(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "object" && cause !== null && "code" in cause &&
    ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"].includes(String(cause.code));
}
