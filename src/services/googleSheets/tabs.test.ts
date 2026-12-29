import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { sheets_v4 } from "googleapis";
import { resolveCompatibleSheetTitle, resetEnsuredTabsCache } from "./tabs";

afterEach(resetEnsuredTabsCache);

type Tab = { title: string; sheetId: number };
const sheetsWith = (tabs: Tab[]) => ({
  spreadsheets: { get: async () => ({ data: { sheets: tabs.map((properties) => ({ properties })) } }) },
}) as unknown as sheets_v4.Sheets;

for (const [old, current] of [["Duplicates", "Duplicate Forms"], ["Bad Leads", "Bad Form Leads"]]) {
  test(`${old} and ${current} together is a conflict; a writer never silently chooses a tab`, async () => {
    const sheets = sheetsWith([{ sheetId: 2, title: old }, { sheetId: 99, title: current }]);
    await assert.rejects(resolveCompatibleSheetTitle(sheets, "fixture", current), /sheet_title_conflict/);
  });

  test(`a warm writer observes the rename of ${old} without a local cache reset`, async () => {
    const tabs = [{ sheetId: 2, title: old }];
    const sheets = sheetsWith(tabs);
    assert.equal(await resolveCompatibleSheetTitle(sheets, "warm-fixture", current), old);
    tabs[0].title = current;
    assert.equal(await resolveCompatibleSheetTitle(sheets, "warm-fixture", current), current);
    assert.equal(await resolveCompatibleSheetTitle(sheets, "warm-fixture", old), current);
  });
}
