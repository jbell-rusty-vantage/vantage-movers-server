import helmet from "helmet";

/**
 * Security headers for a JSON API. Two defaults differ on purpose:
 * - Cross-Origin-Resource-Policy is `cross-origin`: `cors` in `app.ts` decides who may read a response, and the quote
 *   sites and the browser extension legitimately call from other origins.
 * - Strict-Transport-Security is left to Vercel, which already sends a longer one (two years, preload).
 */
export const securityHeaders = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
  },
  crossOriginResourcePolicy: { policy: "cross-origin" },
  strictTransportSecurity: false,
});
