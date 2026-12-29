import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { sheets_v4 } from "googleapis";
import { resolveCompatibleSheetTitle, resetEnsuredTabsCache } from "./tabs";

afterEach(resetEnsuredTabsCache);

type Tab = { title: string; sheetId: number };
const sheetsWith = (tabs: Tab[]) => ({
  spreadsheets: { get: async () => ({ data: { sheets: tabs.map((properties) => ({ properties })) } }) },
}) as unknown as sheets_v4.Sheets;

test("both the old and new title is a conflict; a writer never silently chooses a tab", async () => {
  const sheets = sheetsWith([{ sheetId: 2, title: "Duplicates" }, { sheetId: 99, title: "Duplicate Forms" }]);
  await assert.rejects(resolveCompatibleSheetTitle(sheets, "fixture", "Duplicate Forms"), /sheet_title_conflict/);
});

test("a warm writer observes the legacy tab rename without a local cache reset", async () => {
  const tabs = [{ sheetId: 2, title: "Duplicates" }];
  const sheets = sheetsWith(tabs);
  assert.equal(await resolveCompatibleSheetTitle(sheets, "warm-fixture", "Duplicate Forms"), "Duplicates");
  tabs[0].title = "Duplicate Forms";
  assert.equal(await resolveCompatibleSheetTitle(sheets, "warm-fixture", "Duplicate Forms"), "Duplicate Forms");
  assert.equal(await resolveCompatibleSheetTitle(sheets, "warm-fixture", "Duplicates"), "Duplicate Forms");
});
