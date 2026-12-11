import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
  test: {
    environment: "jsdom",
    // Same origin as the mocked API so jsdom applies no CORS checks to MSW responses
    environmentOptions: { jsdom: { url: "http://api.test/" } },
    globals: true,
    setupFiles: ["./test/setup.ts"],
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**", ".next/**", "e2e/**"],
    coverage: {
      provider: "v8",
      // Logic lives in stores, hooks and lib; components are covered by RTL + E2E (plan 5.3)
      include: ["stores/**", "hooks/**", "lib/**"],
      exclude: ["**/*.test.{ts,tsx}"],
      reporter: ["text-summary", "html"],
      // A ratchet a little under today's numbers (2026-12-11). Raise it as coverage grows.
      thresholds: {
        "stores/**": { lines: 80 },
        "hooks/**": { lines: 80 },
        "lib/**": { lines: 68 },
      },
    },
    env: {
      NEXT_PUBLIC_API_URL: "http://api.test/api",
      NEXT_PUBLIC_SOCKET_URL: "http://api.test",
    },
  },
});
