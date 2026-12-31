/**
 * Print every HTTP route the server answers, read from the running Express app rather than a hand-kept list.
 *
 *   pnpm routes                      # every route: method, path, guards, handler, file:line
 *   pnpm routes sheet-sync           # only lines that contain the text
 *   pnpm --silent routes --compare   # without file:line, for a before-and-after diff of a route move
 *
 * "Guards" are the named middleware that run before the handler for that exact path, in order. The hash is of the
 * handler's source text, so a moved handler keeps it and an edited one does not. It cannot see values a handler
 * was built with (`handleCatalogList("agents")` and `("merchants")` share a hash). Nothing connects to Mongo.
 */
import { createHash } from "node:crypto";
import express from "express";

type Handler = ((...args: unknown[]) => unknown) & { stack?: Layer[] };
type Route = { path: string; methods: Record<string, boolean>; stack: { handle: Handler; method?: string }[] };
type Layer = { handle: Handler; route?: Route; match(path: string): boolean };

/** Middleware every request passes. Left out of the guard list because it is the same for all routes. */
const EVERY_REQUEST = new Set(["result" /* pino-http */, "corsMiddleware", "jsonParser", "urlencodedParser", "saveSheetSyncReceiptMiddleware"]);
const registeredAt = new WeakMap<object, string>();

function recordRegistrations(): void {
  const prototype = (express.Router as unknown as { prototype: { route(path: string): object } }).prototype;
  const original = prototype.route;
  prototype.route = function route(routePath: string) {
    const created = original.call(this, routePath);
    const frame = new Error().stack?.split("\n").find((line) => /[\\/]src[\\/].*\.ts:\d+/.test(line));
    const found = frame?.match(/([\\/]src[\\/].*\.ts):(\d+)/);
    if (found) registeredAt.set(created, `${found[1]!.slice(1).replaceAll("\\", "/")}:${found[2]}`);
    return created;
  };
}

const nameOf = (handler: Handler) => handler.name || "anonymous";
const LITERAL = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/;
/**
 * An imported helper compiles to `(0,import_x.helper)`, a local one to `helper`. Moving a handler must not change its
 * hash, so those and the spacing between tokens are normalized. Text inside quotes is kept exactly.
 */
export const hashOf = (handler: { toString(): string }) => {
  const source = handler.toString()
    .replace(/\(0,\s*import_\w+\.(\w+)\)/g, " $1")
    .replace(/\bimport_\w+\./g, "")
    .split(LITERAL)
    .map((part, i) => (i % 2 ? part : part.replace(/\s+/g, " ").replace(/ ?([^\w$ ]) ?/g, "$1")))
    .join("");
  return createHash("sha1").update(source).digest("hex").slice(0, 8);
};

function* routesOf(stack: Layer[]): Generator<Route> {
  for (const layer of stack) {
    if (layer.route) yield layer.route;
    else if (layer.handle.stack) yield* routesOf(layer.handle.stack);
  }
}

/** Walks the app the way Express does for one request, and stops at the wanted route or at one that answers first. */
function guardsBefore(stack: Layer[], target: Route, method: string, url: string, guards: string[]): "found" | "shadowed" | null {
  for (const layer of stack) {
    if (!layer.match(url)) continue;
    if (layer.route) {
      if (layer.route === target) return "found";
      if (layer.route.methods[method] || layer.route.methods._all) return "shadowed";
    } else if (layer.handle.stack) {
      const result = guardsBefore(layer.handle.stack, target, method, url, guards);
      if (result) return result;
    } else if (!EVERY_REQUEST.has(nameOf(layer.handle))) {
      guards.push(nameOf(layer.handle));
    }
  }
  return null;
}

export type RouteEntry = {
  method: string;
  path: string;
  guards: string[];
  handler: string;
  /** False when an earlier route answers the same request first. */
  reachable: boolean;
  registeredAt: string;
};

export async function listRoutes(): Promise<RouteEntry[]> {
  recordRegistrations();
  const { default: app } = await import("../src/app.js");
  const stack = (app as unknown as { router: { stack: Layer[] } }).router.stack;
  const entries: RouteEntry[] = [];
  for (const route of routesOf(stack)) {
    for (const method of Object.keys(route.methods)) {
      const guards: string[] = [];
      const url = route.path.replace(/:\w+/g, "65f0000000000000000000cd");
      const reachable = guardsBefore(stack, route, method, url, guards) === "found";
      const chain = route.stack.filter((entry) => !entry.method || entry.method === method).map((entry) => entry.handle);
      const handler = chain.at(-1)!;
      entries.push({
        method: method === "_all" ? "ALL" : method.toUpperCase(),
        path: route.path,
        guards: [...guards, ...chain.slice(0, -1).map(nameOf)],
        handler: `${nameOf(handler)}#${hashOf(handler)}`,
        reachable,
        registeredAt: registeredAt.get(route) ?? "unknown file",
      });
    }
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const text = args.find((arg) => !arg.startsWith("--")) ?? "";
  const lines = (await listRoutes()).map((route) => [
    route.method.padEnd(6),
    route.path,
    `[${route.guards.join(" > ") || "no guard middleware"}]`,
    route.handler,
    ...(route.reachable ? [] : ["UNREACHABLE: an earlier route answers first"]),
    ...(args.includes("--compare") ? [] : [route.registeredAt]),
  ].join("  "));
  console.log(lines.filter((line) => line.includes(text)).join("\n"));
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("ops/route-inventory.ts")) {
  main().then(() => process.exit(0), (error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
