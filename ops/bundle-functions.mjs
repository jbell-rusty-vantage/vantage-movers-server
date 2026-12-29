#!/usr/bin/env node
/**
 * CI only: bundle the Vercel functions with esbuild before `vercel build`.
 *
 * @vercel/node starts a new TypeScript project for every function, one after another, and each one
 * loaded every file the root tsconfig includes: seven times the whole repo (151 s on December 29,
 * 2026). This writes one JavaScript file per function to `dist/functions/` and replaces each
 * `api/**` entry with a stub that re-exports it. Function paths, and therefore the durations and
 * queue triggers in `vercel.json`, do not change.
 *
 * It overwrites tracked files, so it refuses to run outside CI without `--no-stubs`.
 *
 * Usage: node ops/bundle-functions.mjs [--no-stubs]
 */
import { build } from "esbuild";
import { globSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const writeStubs = !process.argv.includes("--no-stubs");
if (writeStubs && !process.env.CI) {
  console.error("This replaces api/**/*.ts with stubs. Outside CI, use --no-stubs.");
  process.exit(1);
}

const posix = (file) => file.split(path.sep).join("/");
const entries = globSync("api/**/*.ts").map(posix).filter((file) => !file.endsWith(".test.ts")).sort();
const configured = Object.keys(JSON.parse(readFileSync("vercel.json", "utf8")).functions);
const missing = configured.filter((file) => !entries.includes(file));
if (missing.length) throw new Error(`vercel.json names functions that do not exist: ${missing.join(", ")}`);

rmSync("dist", { recursive: true, force: true });

const shared = {
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  // node_modules stay external: Vercel traces and packages them as before.
  packages: "external",
  // AppError.name comes from `new.target.name`, and esbuild renames clashing classes without this.
  keepNames: true,
  // Stack traces keep pointing at src/**. Inline, because Vercel does not trace a separate .map file.
  sourcemap: "inline",
  sourcesContent: false,
  logLevel: "warning",
};

await build({ ...shared, entryPoints: entries, outbase: "api", outdir: "dist/functions" });

// Input for ops/verify-granot-retention-build.cjs, built with the same options as the functions.
await build({
  ...shared,
  stdin: {
    contents: `
      export { supersededObservations } from "./src/services/granotHistory/supersededObservations";
      export { prepareClosedRun } from "./src/services/granotHistory/prepareClosedRun";
    `,
    resolveDir: process.cwd(),
    loader: "ts",
  },
  outfile: "dist/checks/granot-retention.js",
});

if (writeStubs) {
  for (const entry of entries) {
    const bundle = entry.replace(/^api\//, "dist/functions/").replace(/\.ts$/, ".js");
    const target = posix(path.relative(path.dirname(entry), bundle));
    writeFileSync(entry, [
      "process.setSourceMapsEnabled(true);",
      `module.exports = require("${target}");`,
      "",
    ].join("\n"));
  }
  // `pnpm typecheck` is the type gate. List only the stubs: extending the root tsconfig would inherit
  // its `include` and load the whole repo again for every function.
  writeFileSync("api/tsconfig.json", JSON.stringify({
    compilerOptions: { target: "ES2022", module: "Node16", moduleResolution: "Node16", types: [], noCheck: true },
    files: entries.map((entry) => entry.replace(/^api\//, "./")),
  }));
}

console.log(`Bundled ${entries.length} functions: ${entries.join(", ")}`);
