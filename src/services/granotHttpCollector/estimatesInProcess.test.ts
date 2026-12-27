import assert from "node:assert/strict";
import { test } from "node:test";
import { collectVerifiedEstimates, verifyEstimatesForm } from "./estimatesCollection";
import { normalizeGranotReceipt } from "../granotLifecycle/normalization";
import { buildGranotStatementFromCollectedRow } from "./lifecycleStatement";
import {
  collectEstimatesInProcess,
  parseEstimatesInProcessHtml,
  withSharedGranotSession,
} from "./estimatesInProcess";
import { GranotCollectorError, GranotRequestTimeout, isGranotAccessFailure, openGranotNetworkSession } from "./index";

const ESTIMATES_FORM = `<form action="/wc.dll?mv~estprocessret~SYNTHETIC" method="post">
<input name="STATUS" value="V9"><select name="TYPEDTE"><option value="OPEN">Open Date</option></select>
<input name="DATE1"><input name="DATE2"><select name="FUSTATUS"><option value="10">ALL</option><option value="9">Pool</option></select>
<select name="USER"><option value="">All users</option></select><select name="DEPT"><option value="ALL">ALL</option></select>
<select name="TYPE"><option value="V1">All types</option></select><select name="SORT"><option value="V6">Priority</option></select></form>`;
const ESTIMATES_HTML = `<h1>Follow-Up Estimates, Total of: 2 Transactions</h1>
<table>
  <tr>
    <th>job_no</th><th>open_date</th><th>follow_up</th><th>user</th>
    <th>customer</th><th>email</th><th>phone1</th><th>phone2</th>
    <th>from_city</th><th>from_state</th><th>from_zip</th>
    <th>to_city</th><th>to_state</th><th>to_zip</th><th>move_date</th><th>ref_no</th><th>cf</th><th>miles</th><th>lbs</th><th>rate</th><th>source</th>
    <th><table><tr><th>nested header</th></tr></table></th>
  </tr>
  <tr>
    <td>P5562366</td><td>10/12/2026</td><td>prior: 0</td><td>DEV</td>
    <td>Sample Customer</td><td>sample@example.test</td><td>555-0100</td><td>555-0199</td>
    <td>Miami</td><td>FL</td><td>33101</td>
    <td>Tampa</td><td>FL</td><td>33601</td><td>10/20/2026</td><td>001REF</td><td>250</td><td>12</td><td>400</td><td>1.5</td><td>Top10 Inbounds</td>
    <td>123 Example St</td>
  </tr>
  <tr>
    <td></td><td></td><td></td><td></td>
    <td>Totals</td><td></td><td></td><td></td>
    <td></td><td></td><td></td>
    <td></td><td></td><td></td><td></td><td></td><td>900</td><td>40</td><td>1000</td><td>3</td><td></td>
    <td></td>
  </tr>
  <tr>
    <td>P5562367</td><td>10/12/2026</td><td>called yesterday</td><td>DEV</td>
    <td>No Priority</td><td></td><td>555-0101</td><td></td>
    <td>Orlando</td><td>FL</td><td>32801</td>
    <td></td><td></td><td></td><td></td><td></td><td>10</td><td></td><td></td><td></td><td>Top10 Inbounds</td>
    <td></td>
  </tr>
</table>`;

test("Estimates retries an unverified provider page once and records only complete coverage", async () => {
  const token = "12345678-1234-1234-1234-123456789abc";
  const pages = [
    '<form action="/network"></form>', '<form action="/user"></form>',
    `<a href="/wc.dll?mv~menu~${token}">Menu</a>`, ESTIMATES_FORM, ESTIMATES_HTML,
  ];
  for (const [stage, error] of [[2, /authenticated session/], [3, /form controls/], [4, /expected_results_table_missing/]] as const) {
    for (const persistent of [false, true]) {
      const incomplete = [...pages.slice(0, stage), "<html></html>"];
      const replies = [...incomplete, ...(persistent ? incomplete : pages)];
      let requests = 0;
      const coverage: number[] = [];
      const collection = collectEstimatesInProcess({
        dateWindow: { from: "10/12/2026", to: "10/12/2026" },
        credentials: { networkUsername: "test", networkPassword: "test", username: "test", password: "test" },
        onCoverage: value => { coverage.push(value.rows); },
      }, { fetch: async (url) => {
        if (requests === incomplete.length) assert.match(String(url), /NetLogonWc/);
        assert.ok(requests < replies.length, "the collector exceeded its one retry");
        return new Response(replies[requests++]);
      } });
      if (persistent) await assert.rejects(collection, error);
      else assert.equal((await collection)[0]?.sections.followUpEstimates.length, 2);
      assert.deepEqual(coverage, persistent ? [] : [2]);
      assert.equal(requests, replies.length);
    }
  }
});

test("one wake-up shares one Granot login across collections, each on its own transport", async () => {
  const token = "12345678-1234-1234-1234-123456789abc";
  const route = (url: string, post: boolean) =>
    /NetLogonWc/.test(url) ? '<form action="/network"></form>'
      : /\/network$/.test(url) ? '<form action="/user"></form>'
        : /\/user$/.test(url) ? `<a href="/wc.dll?mv~menu~${token}">Menu</a>`
          : post ? ESTIMATES_HTML : ESTIMATES_FORM;
  const credentials = { networkUsername: "test", networkPassword: "test", username: "test", password: "test" };
  const request = { dateWindow: { from: "10/12/2026", to: "10/12/2026" }, credentials };
  for (const shared of [true, false]) {
    let logins = 0;
    const seen: string[] = [];
    const transport = (name: string): typeof fetch => async (url, init) => {
      if (/NetLogonWc/.test(String(url))) logins++;
      seen.push(name);
      return new Response(route(String(url), init?.method === "POST"));
    };
    const twoRuns = async () => {
      await collectEstimatesInProcess(request, { fetch: transport("first") });
      seen.length = 0;
      await collectEstimatesInProcess(request, { fetch: transport("second") });
    };
    await (shared ? withSharedGranotSession(twoRuns) : twoRuns());
    assert.equal(logins, shared ? 1 : 2, shared ? "shared" : "separate");
    assert.ok(seen.length && seen.every((name) => name === "second"), "the second run's requests use its own transport");
  }
});

test("network login posts LOGON like a browser, names Granot's rejection, and is not redelivered", async () => {
  const page = '<title>Network Login</title><form name="theForm"><input name="CUSTID" value="1"><input name="LOGON_USER">' +
    '<input type="password" name="PASSWORD"><input type="checkbox" name="SAVEPASS" value="ON"><button name="LOGON" value="Login">Login</button></form>' +
    '<script>frm.action="/wc.dll?mp~netlogonret~SYNTHETIC";</script>';
  const posted: URLSearchParams[] = [];
  const login = openGranotNetworkSession({ networkUsername: "net-user", networkPassword: "net-pass" }, {
    fetch: async (_url, init) => {
      if (!init?.body) return new Response(page);
      posted.push(new URLSearchParams(String(init.body)));
      return new Response('<title>Network Login</title><body><div id="loginError">Invalid password</div><input value="net-user"></body>');
    },
  });
  const error = await login.then(() => assert.fail("login should be rejected"), (e: unknown) => e);
  assert.match(String(error), /user login page \(title: Network Login; text: Invalid password\)/);
  assert.doesNotMatch(String(error), /net-pass/);
  assert.deepEqual(Object.fromEntries(posted[0]!), { CUSTID: "1", LOGON_USER: "net-user", PASSWORD: "net-pass", LOGON: "Login" });
  for (const [failure, acknowledged] of [
    [error, true],
    [new GranotCollectorError("schema_drift", "drift"), true],
    [new GranotCollectorError("provider_error", "down"), false],
    [new GranotRequestTimeout(), false],
    [new Error("Granot automation continuation could not be queued"), false],
  ] as const) assert.equal(isGranotAccessFailure(failure), acknowledged, String(failure));
});

test("Pool selection posts verified priority9 and refuses a non-Pool returned row", async () => {
  const posted: string[] = [];
  let result = ESTIMATES_HTML.replace('prior: 0', 'prior: Pool').replace('called yesterday', 'prior: 9');
  const session = { sessionToken: 'SYNTHETIC', request: async (_path: string, init?: { body?: unknown }) => {
    if (!init) return ESTIMATES_FORM;
    posted.push(String(init.body));
    return result;
  }};
  const rows = await collectVerifiedEstimates(session, { from: '10/12/2026', to: '10/12/2026' }, { selection: 'pool' });
  assert.equal(new URLSearchParams(posted[0]).get('FUSTATUS'), '9');
  assert.equal(rows[0]?.sections.followUpEstimates.length, 2);
  result = result.replace('prior: Pool', 'prior: 1');
  await assert.rejects(() => collectVerifiedEstimates(session, { from: '10/12/2026', to: '10/12/2026' }, { selection: 'pool' }), /non-Pool/);
});


test("collection verifies selectors, same-session pagination, counts and capture time", async () => {
  assert.equal(verifyEstimatesForm(ESTIMATES_FORM), true);
  assert.equal(verifyEstimatesForm(ESTIMATES_FORM.replace('value="10">ALL', 'value="10">Pool')), false);
  const first = ESTIMATES_HTML.replace('2 Transactions', '4 Transactions') + '<p>Page 1 of 2</p><a rel="next" href="/wc.dll?mv~estprocessret~SYNTHETIC~2">Next</a>';
  const second = ESTIMATES_HTML.replace('2 Transactions', '4 Transactions').replaceAll('P556236', 'P656236') + '<p>Page 2 of 2</p>';
  const pages = [ESTIMATES_FORM, first, second];
  let summary: unknown;
  const sources = await collectVerifiedEstimates({ sessionToken:'SYNTHETIC', request:async () => pages.shift()! }, { from:'10/12/2026', to:'10/13/2026' }, { onCoverage: s => { summary=s; } });
  assert.equal(sources[0]!.sections.followUpEstimates.length, 4);
  assert.ok(sources[0]!.sections.followUpEstimates.every(row => row.collectedAt && Number.isFinite(Date.parse(row.collectedAt))));
  assert.equal((summary as { rows:number }).rows, 4);
  assert.equal((summary as { requests:number }).requests, 3);
  const unsafe = [ESTIMATES_FORM, first.replace('/wc.dll?mv~estprocessret~SYNTHETIC~2', 'https://evil.invalid/page')];
  await assert.rejects(collectVerifiedEstimates({ sessionToken:'SYNTHETIC', request:async () => unsafe.shift()! }, { from:'10/12/2026', to:'10/12/2026' }, {}), /unsafe/);
});

test("truncated multi-day reports split to complete bounded same-session windows", async () => {
  const pages = [ESTIMATES_FORM, ESTIMATES_HTML.replace('2 Transactions','3 Transactions'), ESTIMATES_HTML, ESTIMATES_HTML.replaceAll('P556236','P756236').replaceAll('10/12/2026','10/13/2026')];
  let count = 0;
  const sources = await collectVerifiedEstimates({ sessionToken:'SYNTHETIC', request:async () => { count++; return pages.shift()!; } }, { from:'10/12/2026', to:'10/13/2026' }, {});
  assert.equal(count, 4);
  assert.equal(sources[0]!.sections.followUpEstimates.length, 4);
  const truncated = [ESTIMATES_FORM, ESTIMATES_HTML.replace('2 Transactions','3 Transactions')];
  await assert.rejects(collectVerifiedEstimates({ sessionToken:'SYNTHETIC', request:async () => truncated.shift()! }, { from:'10/12/2026', to:'10/12/2026' }, {}), /row count/);
});


test("provider ignoring requested Open Date partitions fails closed", async () => {
  const pages = [ESTIMATES_FORM, ESTIMATES_HTML];
  await assert.rejects(collectVerifiedEstimates({ sessionToken:'SYNTHETIC', request:async () => pages.shift()! }, { from:'10/13/2026', to:'10/13/2026' }, {}), /outside the requested/);
});


test("combined Estimates routes preserve canonical fields, hold malformed rows and reject mixed layouts", async () => {
  const html = `<h1>Follow-Up Estimates, Total of: 1 Transactions</h1><table>
    <tr><th>Job No</th><th>Open Date</th><th>Type</th><th>Follow Up</th><th>User</th><th>Customer</th>
    <th>Email</th><th>Phone1</th><th>Phone2</th><th>Origin</th><th>Destination</th><th>Miles</th>
    <th>Move Date</th><th>CF</th><th>Lbs</th><th>Rate</th><th>Estimate</th><th>Ref No</th><th>Source</th></tr>
    <tr><td>P5562366</td><td>10/12/2026</td><td></td><td>prior: Pool</td><td>DEV</td><td>Sample</td>
    <td></td><td>3055550123</td><td></td><td><b>East Boston , MA 02128 </b></td><td>St. Paul, MN 55101</td>
    <td></td><td>10/20/2026</td><td>250</td><td></td><td></td><td></td><td>001REF</td><td>Synthetic</td></tr></table>`;
  const sources = await collectVerifiedEstimates({ sessionToken: "test", request: async (_, init) => init ? html : ESTIMATES_FORM },
    { from: "10/12/2026", to: "10/12/2026" }, { selection: "pool" });
  const row = sources[0]!.sections.followUpEstimates[0]!;
  assert.equal(row.values.estimates_hold_reason, undefined);
  const statement = buildGranotStatementFromCollectedRow({ row, sourceLabel: "Synthetic", section: "followUpEstimates" });
  assert.deepEqual([statement.from_city, statement.from_state, statement.from_zip, statement.to_city, statement.to_state, statement.to_zip],
    ["East Boston", "MA", "02128", "St. Paul", "MN", "55101"]);
  for (const invalid of [", 0", "", "Unknown, ZZ 55101", "St. Paul, MN 00000", "A, B, MN 55101", "St. Paul, MN 5510"]) {
    const held = parseEstimatesInProcessHtml(html.replace("St. Paul, MN 55101", invalid)).sources[0]!.sections.followUpEstimates[0]!;
    assert.equal(held.values.estimates_hold_reason, "invalid_combined_location");
    assert.equal(held.values.from_zip, undefined);
  }
  for (const headers of ["", "<th>Origin</th>", "<th>Destination</th><th>From Zip</th>"]) {
    assert.deepEqual(parseEstimatesInProcessHtml(html.replace("<th>Destination</th>", headers)).diagnostics,
      ["required_headers_missing_or_ambiguous"]);
  }
});

test("provider multiline move date extracts canonical start and preserves end evidence", () => {
  for (const [cell, expected, end] of [
    ['<b>10/20/2026<br> / / </b>','10/20/2026','/ /'],
    ['<b>10/20/2026<br>10/22/2026</b>','10/20/2026','10/22/2026'],
    ['<b>1/2/2027<br> / / </b>','01/02/2027','/ /'],
    ['<b> / / <br> / / </b>',undefined,'/ /'],
    ['',undefined,undefined],
  ] as const) {
    const parsed = parseEstimatesInProcessHtml(ESTIMATES_HTML.replace('<td>10/20/2026</td>', `<td>${cell}</td>`));
    const row = parsed.sources[0]!.sections.followUpEstimates[0]!;
    assert.equal(row.values.move_date, expected);
    assert.equal(row.values.move_date_end_evidence, end);
    const statement = buildGranotStatementFromCollectedRow({ row, sourceLabel: 'Top10 Inbounds', section: 'followUpEstimates' });
    // Use a complete synthetic contact so the assertion checks actual canonical receipt compatibility.
    statement.phone = '3055550123';
    const normalized = normalizeGranotReceipt({ observation_channel:'granot_http_automation', captured_at:new Date('2026-10-14T12:00:00Z'), channel_operation_kind:'lead_snapshot_apply', channel_operation_id:'synthetic:move-date', payload:statement });
    assert.equal(normalized.issues.some(issue => issue.code === 'invalid_move_date'),false);
    assert.equal(normalized.normalization_result,'valid');
  }
});

test("provider job links and email annotations keep primary identity and contact separate", () => {
  const html = ESTIMATES_HTML.replace('<td>P5562366</td>','<td>\n  <a href="/synthetic-job">P5562366</a>\n  <br><br><b>FLAG</b>\n</td>').replace('<td>sample@example.test</td>', '<td>\n  sample@example.test\n  <br><b>LABEL</b>\n</td>');
  const row = parseEstimatesInProcessHtml(html).sources[0]!.sections.followUpEstimates[0]!;
  assert.equal(row.values.job_no,'P5562366');
  assert.equal(row.values.job_no_annotation_evidence,'FLAG');
  assert.equal(row.values.email,'sample@example.test');
  assert.equal(row.values.email_annotation_evidence,'LABEL');
  const statement = buildGranotStatementFromCollectedRow({ row, sourceLabel:'Top10 Inbounds', section:'followUpEstimates' });
  statement.phone = '3055550123';
  const normalized = normalizeGranotReceipt({ observation_channel:'granot_http_automation', captured_at:new Date('2026-10-14T12:00:00Z'), channel_operation_kind:'lead_snapshot_apply', channel_operation_id:'synthetic:annotations', payload:statement });
  assert.equal(normalized.normalization_result,'valid');
  assert.equal(normalized.identity.normalized_job_no,'P5562366');
  assert.equal(normalized.issues.some(issue => issue.code === 'invalid_email'),false);
});
