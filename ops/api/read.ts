import { LOCAL_API_URL, verifyLocalApi, verifyLocalMongo } from "../local-runtime";

const origins = {
  local: LOCAL_API_URL,
  preview: "https://vantage-sites-preview-api.vercel.app",
  production: "https://vantage-movers-main-server.vercel.app",
} as const;

async function main() {
  const [target, path = "/api/v1/testimonials?limit=1", ...extra] = process.argv.slice(2);
  if ((target !== "local" && target !== "preview" && target !== "production") || extra.length) {
    throw new Error("Usage: pnpm api:read local|preview|production [v1-path]");
  }
  const origin = origins[target];
  const url = new URL(path, origin);
  if (!path.startsWith("/api/v1/") || url.origin !== origin || !url.pathname.startsWith("/api/v1/") || url.hash) {
    throw new Error("Supply a relative /api/v1/ path on the chosen origin.");
  }
  let secret: string;
  const headers = new Headers({ accept: "application/json" });
  if (target === "local") {
    await verifyLocalMongo();
    await verifyLocalApi();
    secret = "local-dev-secret";
  } else {
    if (process.env.VANTAGE_API_BASE_URL !== origin || !process.env.VANTAGE_API_SECRET?.trim()) {
      throw new Error("Inject the selected origin and its vault credential into this process.");
    }
    secret = process.env.VANTAGE_API_SECRET.trim();
    if (target === "preview" && process.env.VANTAGE_API_PROTECTION_BYPASS) {
      headers.set("x-vercel-protection-bypass", process.env.VANTAGE_API_PROTECTION_BYPASS);
    }
  }
  headers.set("x-api-secret", secret);
  const res = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`GET ${target} returned HTTP ${res.status}`);
  const body = await res.json();
  console.log(JSON.stringify({ status: res.status, body }, null, 2));
}

void main().catch((error: Error) => { console.error(error.message); process.exitCode = 1; });
