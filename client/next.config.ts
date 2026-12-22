import type { NextConfig } from "next";
import { networkInterfaces } from "node:os";

/*
 * `next dev` serves its own scripts (HMR, chunks) only to localhost. Opening the app
 * from a phone at http://<this machine>:3000 needs this machine's LAN addresses
 * allowed too, or the page never hydrates. Dev only: production ignores this.
 * Add more hosts with DEV_ALLOWED_ORIGINS (comma-separated).
 */
const lanAddresses = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && a.family === "IPv4" && !a.internal)
  .map((a) => a!.address);
const extraDevOrigins = (process.env.DEV_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

// Backend origin for the /api proxy below (no trailing slash, no /api)
const apiProxyTarget = (process.env.API_PROXY_TARGET || "http://localhost:5000").replace(/\/+$/, "");

/*
 * A hosted build (Vercel production or preview) must point at a real API. Without
 * these the build would quietly fall back to localhost and every page would fail.
 */
if (process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview") {
  const problems = [
    ["API_PROXY_TARGET", process.env.API_PROXY_TARGET],
    ["NEXT_PUBLIC_SOCKET_URL", process.env.NEXT_PUBLIC_SOCKET_URL],
  ]
    .filter(([, value]) => !value || !/^https:\/\//.test(value) || /localhost|127\.0\.0\.1/.test(value))
    .map(([key]) => `${key} must be the API's public https:// origin`);
  // proxy.ts sends it with every API call, and the API refuses calls without it
  if ((process.env.WEB_PROXY_SECRET ?? "").length < 32)
    problems.push("WEB_PROXY_SECRET must be the same 32+ character secret the API has");
  // Avatars load only from our own cloud (img-src in lib/csp.ts)
  if (!process.env.CLOUDINARY_CLOUD_NAME)
    problems.push('CLOUDINARY_CLOUD_NAME must be the API\'s cloud name, or "none" if uploads are off');
  if (problems.length) throw new Error(`Deployment config:\n  - ${problems.join("\n  - ")}`);
}

// Sent with every page, next to the Content Security Policy from proxy.ts. Browsers
// ignore HSTS over plain http, so it does nothing in development.
const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  // E2E builds into its own folder so it can run beside `next dev` (see playwright.config.ts)
  distDir: process.env.NEXT_DIST_DIR || ".next",
  allowedDevOrigins: [...lanAddresses, ...extraDevOrigins],
  // No remotePatterns: message photos are private (S18) and come through /api as they
  // are, so /_next/image may fetch nothing from other sites (S36)

  // Serve the API same-origin: the browser calls /api/* here and Next proxies it
  // to the backend. Auth cookies (refresh token, session hint, OAuth state) are
  // then first-party to the web app, and SameSite=Lax just works.
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },

  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiProxyTarget}/api/:path*` }];
  },
};

export default nextConfig;
