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
    env: {
      NEXT_PUBLIC_API_URL: "http://api.test/api",
      NEXT_PUBLIC_SOCKET_URL: "http://api.test",
    },
  },
});
