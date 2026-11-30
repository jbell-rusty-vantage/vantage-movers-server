import { logger } from "../../logger";
import { assertLeadTargetWritesAllowed } from "../sheetSync/writerFence";
import type { SheetSyncEntry } from "../../models/schemaHelpers";
import {
  formatGoogleApiError,
  redactSpreadsheetId,
  resolveAuthConfigSummary,
} from "./diagnostics";
import { getSheetsClient } from "./auth";
import { upsertRow } from "./rowLookup";
import { ensureTabsAndHeaders, resolveCompatibleSheetTitle } from "./tabs";
import type { SyncableDocument, SyncTarget } from "./types";

export async function syncRowToTargets(
  document: SyncableDocument,
  targets: SyncTarget[],
  row: string[] | ((target: SyncTarget) => string[]),
): Promise<SheetSyncEntry[]> {
  await assertLeadTargetWritesAllowed(targets);
  const sheets = getSheetsClient();
  const authSummary = resolveAuthConfigSummary();
  const documentId = document._id.toString();
  const results: SheetSyncEntry[] = [];

  logger.info({
    msg: "sheets.sync.started",
    documentId,
    targetCount: targets.length,
    targets: targets.map((target) => ({
      target: target.target,
      spreadsheetId: redactSpreadsheetId(target.spreadsheetId),
      tabName: target.tabName,
    })),
    clientEmail: authSummary.clientEmail ?? null,
  });

  for (const requestedTarget of targets) {
    let target = requestedTarget;
    try {
      target = { ...target, tabName: await resolveCompatibleSheetTitle(sheets, target.spreadsheetId, target.tabName) };
      // Only ensure the tab this sync actually writes to. Ensuring every
      // sibling tab (`target.ensureTabs`) on each row sync rewrote 5+ header
      // rows per source-sheet write and was the main driver of Sheets
      // write-quota exhaustion. Full provisioning of all tabs remains the job
      // of `ensureAllConfiguredSheetTabs` at bootstrap.
      await ensureTabsAndHeaders(sheets, target.spreadsheetId, [
        { tabName: target.tabName, headers: target.headers },
      ]);
      const existingSync = document.sheet_sync?.find((entry) => entry.target === target.target);
      const rowNumber = await upsertRow(
        sheets,
        target.spreadsheetId,
        target.tabName,
        target.headers,
        typeof row === "function" ? row(target) : row,
        documentId,
        existingSync?.row_number,
      );
      results.push({
        target: target.target,
        spreadsheet_id: target.spreadsheetId,
        tab_name: target.tabName,
        row_number: rowNumber,
        status: "synced",
        last_synced_at: new Date(),
        updated_since_last_sync: false,
      });
      logger.info({
        msg: "sheets.sync.target.ok",
        documentId,
        target: target.target,
        spreadsheetId: redactSpreadsheetId(target.spreadsheetId),
        tabName: target.tabName,
        rowNumber: rowNumber ?? null,
      });
    } catch (error) {
      const details = formatGoogleApiError(error);
      const lastError = details.hint ? `${details.message} — ${details.hint}` : details.message;

      logger.error(
        {
          err: error,
          msg: "sheets.sync.target.failed",
          documentId,
          target: target.target,
          spreadsheetId: redactSpreadsheetId(target.spreadsheetId),
          tabName: target.tabName,
          clientEmail: authSummary.clientEmail ?? null,
          googleCode: details.code ?? null,
          googleStatus: details.status ?? null,
          googleReasons: details.reasons,
          hint: details.hint ?? null,
          lastError,
        },
        "Google Sheets sync failed for target",
      );

      results.push({
        target: target.target,
        spreadsheet_id: target.spreadsheetId,
        tab_name: target.tabName,
        status: "failed",
        last_error: lastError,
        updated_since_last_sync: true,
      });
    }
  }

  const failed = results.filter((entry) => entry.status === "failed").length;
  logger.info({
    msg: "sheets.sync.finished",
    documentId,
    synced: results.length - failed,
    failed,
  });

  return results;
}
