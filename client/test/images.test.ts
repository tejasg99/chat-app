import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasRemoteMatch } from "next/dist/shared/lib/match-remote-pattern";

// What /_next/image agrees to fetch (S36)
const allows = async (url: string) => {
  const { default: config } = await import("../next.config");
  return hasRemoteMatch([], (config.images?.remotePatterns ?? []) as never, new URL(url));
};
const photo = (cloud: string, folder = "chat-app/messages") =>
  `https://res.cloudinary.com/${cloud}/image/upload/v1766000000/${folder}/abc.jpg`;

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllEnvs());

describe("image optimizer sources", () => {
  it("takes our own message photos and nothing else", async () => {
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "ours");
    expect(await allows(photo("ours"))).toBe(true);
    for (const url of [
      photo("someone-else"),
      photo("ours", "other-app"),
      `${photo("ours")}?w=1`,
      "https://res.cloudinary.com/ours/image/fetch/v1/chat-app/messages/https://evil.example/x.png",
      "https://lh3.googleusercontent.com/a/photo",
    ]) {
      expect(await allows(url), url).toBe(false);
    }
  });

  it("takes nothing when uploads are off or the cloud isn't set", async () => {
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "none");
    expect(await allows(photo("none"))).toBe(false);
    vi.resetModules();
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "");
    expect(await allows(photo("ours"))).toBe(false);
  });
});
