const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { globSync, readFileSync, realpathSync } = require("node:fs");
const { cp, lstat, mkdir, mkdtemp, readlink, rm, symlink } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { dirname, isAbsolute, join, relative, resolve } = require("node:path");
const test = require("node:test");
const { promisify } = require("node:util");

// Run after ops/bundle-functions.mjs and `vercel build`. Synthetic rows; no database or credentials.
// The retention modules come from a bundle built with the same options as the functions.
const { supersededObservations, prepareClosedRun } = require(resolve("dist/checks/granot-retention.js"));

test("every bundled function is packaged unchanged in the Vercel output", () => {
  const bundles = globSync("dist/functions/**/*.js");
  assert.ok(bundles.length > 0);
  for (const bundle of bundles) {
    const name = bundle.replaceAll("\\", "/").replace(/^dist\/functions\//, "").replace(/\.js$/, "");
    const packaged = readFileSync(resolve(`.vercel/output/functions/api/${name}.func`, bundle));
    assert.ok(packaged.equals(readFileSync(bundle)), name);
  }
});

/**
 * Rebuilds one function's folder as Vercel deploys it: the `.func` files plus the package links that
 * `filePathMap` lists. A link may only point inside the function, so nothing is borrowed from the repo.
 */
async function unpackFunction(name, folder) {
  const packaged = resolve(`.vercel/output/functions/${name}.func`);
  await cp(packaged, folder, { recursive: true, verbatimSymlinks: true });
  const config = JSON.parse(readFileSync(join(packaged, ".vc-config.json"), "utf8"));
  await Promise.all(Object.entries(config.filePathMap ?? {}).map(async ([target, source]) => {
    const from = resolve(source);
    const to = join(folder, target);
    await mkdir(dirname(to), { recursive: true });
    if (!(await lstat(from)).isSymbolicLink()) return cp(from, to, { recursive: true });
    const linked = relative(process.cwd(), resolve(dirname(from), await readlink(from)));
    assert.ok(!linked.startsWith("..") && !isAbsolute(linked), `${target} links outside the repository`);
    await symlink(join(folder, linked), to, "junction"); // "junction" only matters on Windows
  }));
  return config.handler;
}

/**
 * Runs in its own process inside the unpacked folder. Bundled code loads some packages lazily, so each is
 * required by name. A package that a dependency loads lazily goes unnoticed unless it is named here.
 */
async function startFunction(folder, handler, name) {
  const { createRequire, isBuiltin } = require("node:module");
  const { sep } = require("node:path");
  const started = createRequire(join(folder, handler))(`./${handler.split("/").at(-1)}`).default;
  if (typeof started !== "function") throw new Error("the default export is not a function");

  const bundle = join(folder, name.replace(/^api\//, "dist/functions/") + ".js");
  const load = createRequire(bundle);
  const packages = new Set([...readFileSync(bundle, "utf8").matchAll(/\brequire\("([^".][^"]*)"\)/g)].map((match) => match[1]));
  for (const id of packages) if (!isBuiltin(id)) load(id);

  // Every Google Sheets and Cloud Storage call goes through gaxios, which imports node-fetch on first use.
  const gaxios = Object.keys(require.cache).find((file) => file.includes(`${sep}node_modules${sep}gaxios${sep}`));
  if (gaxios) await import(require("node:url").pathToFileURL(createRequire(gaxios).resolve("node-fetch")).href);

  const outside = Object.keys(require.cache).filter((file) => !file.startsWith(folder + sep));
  if (outside.length) throw new Error(`loaded from outside the function: ${outside[0]}`);

  if (name === "api/index") {
    const server = require("node:http").createServer(started).listen(0, "127.0.0.1");
    await require("node:events").once(server, "listening");
    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
    if (response.status !== 200) throw new Error(`GET /health returned ${response.status}`);
  }
}

// A package missing from the output passes every other check and first fails in production.
test.describe("each function starts outside the repository with only its packaged files", { concurrency: true }, () => {
  for (const entry of Object.keys(JSON.parse(readFileSync("vercel.json", "utf8")).functions)) {
    const name = entry.replace(/\.ts$/, "");
    test.it(name, async (t) => {
      const folder = realpathSync(await mkdtemp(join(tmpdir(), "vantage-function-")));
      t.after(() => rm(folder, { recursive: true, force: true }));
      const handler = await unpackFunction(name, folder);
      const script = `const { readFileSync } = require("node:fs"); const { join } = require("node:path");
        (${startFunction})(${JSON.stringify(folder)}, ${JSON.stringify(handler)}, ${JSON.stringify(name)})
          .then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });`;
      // No database address and no secrets: starting must not need either.
      const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: "production", VERCEL_REGION: "iad1", VERCEL_DEPLOYMENT_ID: "dpl_check" };
      await promisify(execFile)(process.execPath, ["-e", script], { cwd: folder, env, timeout: 60_000 });
    });
  }
});

const targetId = "507f1f77bcf86cd799439011";

for (const [model, collection] of [
  ["FormLead", "form_leads"],
  ["CallLead", "call_leads"],
]) {
  test(`built retention looks up a ${model} and preserves its current observation`, async () => {
    const winner = { observation_id: "current", captured_at: new Date(1) };
    const db = {
      collection(name) {
        assert.equal(name, collection);
        return {
          find({ _id }) {
            const leadIds = _id.$in.map((id) => id.toHexString());
            assert.deepEqual(new Set(leadIds), new Set([targetId]));
            const row = { _id: _id.$in[0], last_accepted_granot_observation: winner };
            return { toArray: async () => [row] };
          },
        };
      },
    };
    const chain = (id, time, target = targetId) => ({
      observation: { _id: id, captured_at: time },
      decisions: [{ target: { model, id: target } }],
    });
    const result = await supersededObservations(db, [
      chain("older", new Date(0)),
      chain(winner.observation_id, winner.captured_at),
      chain("invalid-target", new Date(0), "invalid"),
    ]);
    assert.deepEqual(result, new Set(["older"]));
  });
}

test("built retention looks up the automation run before closing it", async () => {
  const db = {
    collection(name) {
      assert.equal(name, "granot_automation_runs");
      return {
        async findOne({ _id }) {
          assert.equal(_id.toHexString(), targetId);
          return { _id };
        },
      };
    },
  };
  const result = await prepareClosedRun(db, targetId, new Date(0));
  assert.deepEqual(result, { reason: "run_still_present" });
});
