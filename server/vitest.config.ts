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
      exclude: [
        "test/**",
        "dist/**",
        "node_modules/**",
        "coverage/**",
        "scripts/**",
        "*.config.ts",
        "server.ts",
      ],
      reporter: ["text-summary", "html"],
      // A ratchet a little under today's numbers (2026-12-11), checked by `npm run test:coverage`
      // in CI. Raise it as coverage grows; never lower it to get a change through.
      thresholds: {
        statements: 85,
        branches: 72,
        functions: 90,
        lines: 88,
        // Plan target (section 5.3): services at 80% or more
        "services/**": { lines: 85 },
      },
    },
  },
});
