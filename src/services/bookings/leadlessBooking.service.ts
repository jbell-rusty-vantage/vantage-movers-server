import type { ClientSession } from "mongoose";
import { createHash } from "node:crypto";
import { toFloridaTimestamp } from "../../utils/easternTime";
import type { CreateLeadlessBookingInput } from "../../validation/v1.validation";
import { BookedLead } from "../../models/BookedLead";
import { BookingLeadReconciliationCase } from "../../models/BookingLeadReconciliationCase";
import { deriveBookedLeadAgentAllocations, resolveAgentAllocations } from "../agents";
import { resolveActiveMerchantName } from "../catalog";
import { upsertCustomerFromBookingContact } from "../customers/customerFromLead.service";
import {
  finalizeSheetSync,
  persistSheetSyncIntent,
  runSheetSyncWrite,
  type FullSheetSyncJob,
} from "../sheetSync";
import { V1ServiceError } from "../v1ServiceError";
import { buildBookedLeadWarnings } from "./bookingWarnings";
import { populateBookedLead } from "./bookedLead.service";
import { resolveLeadSourceAssignment } from "../leads/leadSourceCompany";
import { requireBestRelocationImportSource } from "./bestRelocationImportGuard";
import {
  bookingSourceGranularity,
  notProvidedSourceAssignment,
  resolveBookingSourceLabel,
  statedBookingSource,
} from "./bookingSource";
import type { SourceAssignmentSnapshot } from "../employeeBookings/types";
import {
  normalizeComparisonName,
  normalizeJobNo,
} from "./bookingIdentity";
import { normalizePhoneNumberForMatch } from "../../utils/phone";
import {
  buildOwnerPendingCasePayload,
  ownerPendingSheetJob,
  ownerSnapshotLeadName,
  ownerSnapshotPhone,
  type OwnerPendingMatchExtras,
} from "./ownerBookingAttach";

function importLeadlessBookingJob(bookingId: string): FullSheetSyncJob {
  return {
    resource: "booked_lead",
    operation: "leadless_booking.create",
    bookingId,
  };
}

type LeadlessBookingSource = {
  companySlug: string;
  assignment: Omit<SourceAssignmentSnapshot, "channel">;
  channel: "call" | "form";
  /** `BookedLead.source`. */
  label: string;
  granularity?: ReturnType<typeof bookingSourceGranularity>;
};

function leadlessSheetJob(bookingId: string, ownerPending: boolean): FullSheetSyncJob {
  return ownerPending ? ownerPendingSheetJob(bookingId) : importLeadlessBookingJob(bookingId);
}

async function resolveLeadlessBookingSource(
  input: Pick<CreateLeadlessBookingInput, "source_company" | "source" | "source_granularity_label">,
  tx: { session?: ClientSession; now: Date },
): Promise<LeadlessBookingSource> {
  if (input.source_granularity_label) {
    const { company, granularity } = await resolveBookingSourceLabel(input.source_granularity_label, tx.session);
    const assignment = {
      source_company: String(company.company_slug),
      lead_source_company: company._id,
      source_granularity_id: granularity._id,
      source_granularity_key: granularity.granularity_key,
      source_company_label_snapshot: company.owner_label,
      source_granularity_label_snapshot: granularity.owner_label,
      crm_source_label_snapshot: granularity.crm_label,
    };
    return {
      companySlug: assignment.source_company,
      assignment,
      channel: granularity.channel === "call" ? "call" : "form",
      label: assignment.source_company,
      granularity: bookingSourceGranularity({ company, granularity }, "booking_input", tx.now),
    };
  }
  const sourceLabel = statedBookingSource(input.source);
  const stated = sourceLabel ?? statedBookingSource(input.source_company);
  const channel: "call" | "form" = /inbound|call/i.test(sourceLabel ?? "")
    ? "call"
    : "form";
  if (!stated) {
    const assignment = notProvidedSourceAssignment(channel);
    return { companySlug: assignment.source_company, assignment, channel, label: assignment.source_company };
  }
  const { assignment } = await resolveLeadSourceAssignment({
    value: stated,
    channel,
  });
  return {
    companySlug: assignment.source_company,
    assignment,
    channel,
    label:
      assignment.crm_source_label_snapshot ??
      assignment.source_granularity_label_snapshot ??
      assignment.source_company_label_snapshot ??
      assignment.source_company,
  };
}

export async function createLeadlessBooking(input: CreateLeadlessBookingInput) {
  const jobNo = input.job_no.trim();
  const resolvedSource = await resolveLeadlessBookingSource(input, { now: new Date() });
  const isBestRelocationImport = requireBestRelocationImportSource(
    input.ingestion_source,
    resolvedSource.companySlug,
  );
  const existingBooking = await BookedLead.findOne({ job_no: jobNo }).select("_id").lean().exec();
  if (existingBooking) {
    throw new V1ServiceError("A booking already exists with this job number", 409);
  }

  const allocationInputs = deriveBookedLeadAgentAllocations({
    agent: input.agent,
    split_agent: input.split_agent,
    binder_amount: input.total_binder_amount,
  });
  const agent_allocations = await resolveAgentAllocations(allocationInputs, {
    includeInactive: isBestRelocationImport,
  });
  const merchant = await resolveActiveMerchantName(input.merchant);
  const warnings = buildBookedLeadWarnings(agent_allocations);
  const depositAmount = input.deposit_amount;
  const customerName = input.customer_name?.trim() ?? "";
  const source = statedBookingSource(input.source) ?? resolvedSource.label;

  const outcome = await runSheetSyncWrite((session) =>
    persistLeadlessBookingCreateInTransaction(
      input,
      {
        jobNo,
        resolvedSource,
        isBestRelocationImport,
        agent_allocations,
        merchant,
        warnings,
        depositAmount,
        customerName,
        source,
      },
      { session, now: new Date() },
    ),
  );

  const { booking, reconciliation_case_id, sheetJob } = outcome;
  await finalizeSheetSync(sheetJob);

  return {
    booking: await populateBookedLead(booking._id),
    message: "Leadless booking created.",
    warnings,
    total_binder_amount: booking.total_binder_amount,
    ...(reconciliation_case_id
      ? { reconciliation_case_id }
      : {}),
  };
}

export async function createLeadlessBookingInTransaction(
  input: CreateLeadlessBookingInput,
  tx: { session?: ClientSession; now: Date },
  extras?: OwnerPendingMatchExtras,
) {
  const jobNo = input.job_no.trim();
  const resolvedSource = await resolveLeadlessBookingSource(input, tx);
  const isBestRelocationImport = requireBestRelocationImportSource(
    input.ingestion_source,
    resolvedSource.companySlug,
  );
  const existingBooking = await BookedLead.findOne({ job_no: jobNo })
    .session(tx.session ?? null)
    .select("_id")
    .lean()
    .exec();
  if (existingBooking) {
    throw new V1ServiceError("A booking already exists with this job number", 409);
  }
  const allocationInputs = deriveBookedLeadAgentAllocations({
    agent: input.agent,
    split_agent: input.split_agent,
    binder_amount: input.total_binder_amount,
  });
  const agent_allocations = await resolveAgentAllocations(allocationInputs, {
    includeInactive: isBestRelocationImport,
  });
  const merchant = await resolveActiveMerchantName(input.merchant);
  const warnings = buildBookedLeadWarnings(agent_allocations);
  const depositAmount = input.deposit_amount;
  const customerName = input.customer_name?.trim() ?? "";
  const source = statedBookingSource(input.source) ?? resolvedSource.label;
  return persistLeadlessBookingCreateInTransaction(
    input,
    {
      jobNo,
      resolvedSource,
      isBestRelocationImport,
      agent_allocations,
      merchant,
      warnings,
      depositAmount,
      customerName,
      source,
    },
    tx,
    extras,
  );
}

export async function persistLeadlessBookingCreateInTransaction(
  input: CreateLeadlessBookingInput,
  prepared: {
    jobNo: string;
    resolvedSource: LeadlessBookingSource;
    isBestRelocationImport: boolean;
    agent_allocations: Awaited<ReturnType<typeof resolveAgentAllocations>>;
    merchant: string;
    warnings: string[];
    depositAmount: number;
    customerName: string;
    source: string;
  },
  tx: { session?: ClientSession; now: Date },
  extras?: OwnerPendingMatchExtras,
  deps: {
    persistSheetSyncIntent?: typeof persistSheetSyncIntent;
  } = {},
) {
  const persistSheetIntent = deps.persistSheetSyncIntent ?? persistSheetSyncIntent;
  const session = tx.session;
  const {
    jobNo,
    resolvedSource,
    isBestRelocationImport,
    agent_allocations,
    merchant,
    warnings,
    depositAmount,
    customerName,
    source,
  } = prepared;
    const customer = customerName
      ? await upsertCustomerFromBookingContact(
          { customer_name: customerName, customer_phone: input.customer_phone, never_match_by_name_alone: true },
          session,
        )
      : undefined;
    const isOwnerPending = !isBestRelocationImport;
    const created = new BookedLead({
      timestamp: toFloridaTimestamp(tx.now),
      book_date: input.book_date,
      job_no: jobNo,
      ...(customerName ? { customer_name: customerName } : {}),
      ...(customer ? { customer: customer._id } : {}),
      agent_allocations,
      total_binder_amount: input.total_binder_amount,
      deposit_amount: depositAmount,
      merchant,
      source,
      ...(resolvedSource.granularity ? { source_granularity: resolvedSource.granularity } : {}),
      is_leadless_booking: true,
      ...(isOwnerPending ? { booking_origin: "owner_booking" as const } : {}),
      local: input.local,
      over_2000: depositAmount > 2000,
      over_4000: depositAmount > 4000,
    });
    await created.save({ session });
    let reconciliation_case_id: string | undefined;
    if (isBestRelocationImport) {
      const phone = input.customer_phone?.trim() || "not provided";
      const leadName = customerName || "Unknown";
      const candidateHash = createHash("sha256")
        .update(`${jobNo}:external_sheet_ingestion`)
        .digest("hex");
      await BookingLeadReconciliationCase.create(
        [
          {
            booking: created._id,
            origin: "external_sheet_ingestion",
            status: "pending",
            reason: "no_match",
            submission: {
              submission_id: `external-sheet:${normalizeJobNo(jobNo) ?? jobNo}`,
              lead_name: leadName,
              normalized_name: normalizeComparisonName(leadName),
              phone_number: phone,
              normalized_phone_number:
                input.customer_phone
                  ? normalizePhoneNumberForMatch(phone) ?? "not_provided"
                  : "not_provided",
              job_no: jobNo,
              normalized_job_no: normalizeJobNo(jobNo) ?? jobNo,
              binder_amount: input.total_binder_amount,
              deposit_amount: depositAmount,
              merchant,
              agent: input.agent,
              ...(input.split_agent
                ? { split_agent: input.split_agent }
                : {}),
              book_date: input.book_date,
              source_assignment: {
                ...resolvedSource.assignment,
                channel: resolvedSource.channel,
              },
            },
            latest_candidates: [],
            match_attempts: [
              {
                attempted_at: new Date(),
                trigger: "initial",
                outcome: "no_match",
                reason: "external_sheet_ingestion",
                candidate_count: 0,
                candidate_snapshot_hash: candidateHash,
                auto_match_policy_version:
                  "best-relocation-conservative-v1",
                enabled_auto_match_rules: [],
              },
            ],
            retry: { attempt_count: 0 },
            resolution_history: [],
            revision: 0,
          },
        ],
        { session },
      );
    } else {
      const phone = ownerSnapshotPhone(extras?.phoneNumber, input.customer_phone);
      const leadName = extras?.leadName ?? ownerSnapshotLeadName(customerName);
      const channel = extras?.channel ?? resolvedSource.channel;
      const ownerCase = new BookingLeadReconciliationCase(
        buildOwnerPendingCasePayload({
          bookingId: created._id,
          jobNo,
          phoneNumber: phone,
          leadName,
          binderAmount: input.total_binder_amount,
          depositAmount,
          merchant,
          agent: input.agent,
          splitAgent: input.split_agent,
          bookDate: input.book_date,
          sourceAssignment: {
            ...resolvedSource.assignment,
            channel,
          },
          reason: extras?.reason ?? "no_match",
          candidates: extras?.candidates,
          shown: extras?.shown,
        }),
      );
      await ownerCase.save({ session });
      reconciliation_case_id = ownerCase._id.toString();
    }
    const sheetJob = leadlessSheetJob(created._id.toString(), isOwnerPending);
    await persistSheetIntent(sheetJob, session);
    return {
      booking: created,
      warnings,
      reconciliation_case_id,
      sheetJob,
    };
}
