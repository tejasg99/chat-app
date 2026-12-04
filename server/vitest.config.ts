import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup-env.ts", "./test/setup.ts"],
    // One mongod is shared; each worker gets its own database (see test/helpers/db.ts)
    pool: "forks",
    testTimeout: 20_000,
    hookTimeout: 60_000,
    coverage: {
      provider: "v8",
      include: ["**/*.ts"],
      exclude: ["test/**", "dist/**", "node_modules/**", "*.config.ts", "server.ts"],
    },
  },
});
