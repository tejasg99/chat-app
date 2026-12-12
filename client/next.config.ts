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

const nextConfig: NextConfig = {
  // E2E builds into its own folder so it can run beside `next dev` (see playwright.config.ts)
  distDir: process.env.NEXT_DIST_DIR || ".next",
  allowedDevOrigins: [...lanAddresses, ...extraDevOrigins],
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com", // Cloudinary for avatars & image messages
      },
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com", // Google OAuth profile pictures
      },
    ],
  },

  // Serve the API same-origin: the browser calls /api/* here and Next proxies it
  // to the backend. Auth cookies (refresh token, session hint, OAuth state) are
  // then first-party to the web app, and SameSite=Lax just works.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiProxyTarget}/api/:path*` }];
  },
};

export default nextConfig;
