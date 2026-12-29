import assert from "node:assert/strict";
import { test } from "node:test";
import { google as fullPackage } from "googleapis";
import { google } from "./googleClient";

/** Every request a client sends, captured before it reaches the network. */
async function requestsFrom(source: Pick<typeof google, "auth" | "sheets" | "storage">) {
  const sent: unknown[] = [];
  const auth = new source.auth.OAuth2();
  auth.request = (async (options: Record<string, unknown>) => {
    const { url, method, data, params, headers, retry, responseType } = options;
    sent.push({
      url: String(url), method, data, params, retry, responseType,
      headers: headers instanceof Headers ? [...headers] : headers,
    });
    return { data: {} };
  }) as unknown as typeof auth.request;

  const sheets = source.sheets({ version: "v4", auth });
  await sheets.spreadsheets.get({ spreadsheetId: "sheet" });
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: "sheet",
    requestBody: { valueInputOption: "RAW", data: [{ range: "A1", values: [["x"]] }] },
  });
  const storage = source.storage({ version: "v1", auth });
  await storage.objects.get({ bucket: "bucket", object: "folder/file", alt: "media" }, { responseType: "arraybuffer" });
  return sent;
}

test("the slim Google client sends the same requests as the full package", async () => {
  const sent = await requestsFrom(google);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent, await requestsFrom(fullPackage));
  assert.equal(google.auth.GoogleAuth, fullPackage.auth.GoogleAuth);
});
