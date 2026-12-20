import { defineConfig, devices } from "@playwright/test";
import { networkInterfaces } from "node:os";

/*
 * E2E runs the real stack: the API (../server) and this app, each on its own port so a
 * normal dev session on 3000/5000 can keep running. Mongo and Redis come from
 * `docker compose up -d` locally and from service containers in CI.
 *
 * The API runs with NODE_ENV=test (no HTTP rate limits, no .env), images kept in memory
 * instead of Cloudinary, and short-lived access tokens so the silent refresh is exercised.
 */
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3100);
const API_PORT = Number(process.env.E2E_API_PORT ?? 5100);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${WEB_PORT}`;
const apiURL = `http://localhost:${API_PORT}`;
const isCI = !!process.env.CI;
// Set on both sides, so every journey also proves that proxy.ts passes it on (S15)
const WEB_PROXY_SECRET = "e2e-web-proxy-secret";

export const E2E_ACCESS_TOKEN_TTL_SECONDS = 20;

/** This machine's LAN address, for the journey that opens the app the way a phone would. */
export const LAN_ADDRESS = Object.values(networkInterfaces())
  .flat()
  .find((a) => a && a.family === "IPv4" && !a.internal)?.address;

export default defineConfig({
  testDir: "./e2e",
  // Journeys use two or three browser contexts each and talk over one API: keep runs predictable
  fullyParallel: false,
  workers: isCI ? 2 : 3,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: isCI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : [
        {
          name: "api",
          command: "npx tsx server.ts",
          cwd: "../server",
          url: `${apiURL}/health`,
          reuseExistingServer: !isCI,
          timeout: 120_000,
          env: {
            NODE_ENV: "test",
            PORT: String(API_PORT),
            MONGODB_URI: process.env.E2E_MONGODB_URI ?? "mongodb://localhost:27017/chatapp_e2e",
            REDIS_URL: process.env.E2E_REDIS_URL ?? "redis://localhost:6379",
            JWT_ACCESS_SECRET: "e2e-access-secret",
            JWT_REFRESH_SECRET: "e2e-refresh-secret",
            JWT_ACCESS_EXPIRES_IN: `${E2E_ACCESS_TOKEN_TTL_SECONDS}s`,
            CLIENT_URL: baseURL,
            WEB_PROXY_SECRET,
            // NODE_ENV=test adds no LAN origins by itself (config/env.ts), so pass this one
            MOBILE_ORIGINS: LAN_ADDRESS ? `http://${LAN_ADDRESS}:${WEB_PORT}` : "",
            UPLOAD_DRIVER: "memory",
            PRESENCE_GRACE_MS: "500",
            // Journeys never reach Have I Been Pwned
            PWNED_PASSWORDS_CHECK: "off",
            LOG_LEVEL: "warn",
          },
        },
        {
          name: "web",
          // CI tests the production build; locally dev mode starts faster
          command: isCI
            ? `npm run build && npx next start --port ${WEB_PORT}`
            : `npx next dev --port ${WEB_PORT}`,
          url: `${baseURL}/login`,
          reuseExistingServer: !isCI,
          timeout: 300_000,
          env: {
            NEXT_DIST_DIR: ".next-e2e",
            API_PROXY_TARGET: apiURL,
            WEB_PROXY_SECRET,
            NEXT_PUBLIC_SOCKET_URL: apiURL,
            NEXT_PUBLIC_API_URL: "",
          },
        },
      ],
});
