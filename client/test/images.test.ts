import { expect, it, vi } from "vitest";

// Message photos are private and never go through the optimizer, so it may fetch
// nothing from other sites: strangers can't run their images through it (S36)
it("gives /_next/image no remote sources", async () => {
  vi.stubEnv("CLOUDINARY_CLOUD_NAME", "ours");
  const { default: config } = await import("../next.config");
  expect(config.images?.remotePatterns ?? []).toEqual([]);
  expect(config.images?.domains ?? []).toEqual([]);
  vi.unstubAllEnvs();
});
