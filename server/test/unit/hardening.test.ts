import { describe, it, expect, vi } from "vitest";
import { detectImageType } from "../../utils/imageType.ts";
import { takeToken } from "../../services/socketRateLimit.service.ts";
import { parseSocketPayload } from "../../validations/socket.validation.ts";
import { directKeyFor } from "../../models/chat.model.ts";

vi.mock("../../config/env.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/env.ts")>();
  return { ...actual, env: { ...actual.env, cloudinaryCloudName: "demo" } };
});

describe("detectImageType", () => {
  it.each([
    ["jpeg", [0xff, 0xd8, 0xff, 0xe0]],
    ["png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]],
    ["gif", [...Buffer.from("GIF89a..")]],
    ["webp", [...Buffer.from("RIFF\0\0\0\0WEBPVP8 ")]],
  ])("recognises %s", (kind, bytes) => {
    expect(detectImageType(Buffer.from(bytes))).toBe(kind);
  });

  it.each([
    ["empty", []],
    ["html", [...Buffer.from("<html>")]],
    ["svg", [...Buffer.from("<svg xmlns=")]],
    ["RIFF but not WEBP (wav)", [...Buffer.from("RIFF\0\0\0\0WAVEfmt ")]],
    ["truncated png", [0x89, 0x50, 0x4e]],
  ])("rejects %s", (_label, bytes) => {
    expect(detectImageType(Buffer.from(bytes))).toBeNull();
  });
});

describe("token bucket", () => {
  const config = { capacity: 3, perSecond: 1 };

  it("allows `capacity` at once, then refills at `perSecond`", async () => {
    const t0 = 1_000_000;
    const take = (now: number) => takeToken("test", "u1", config, now);
    expect(await take(t0)).toBe(true);
    expect(await take(t0)).toBe(true);
    expect(await take(t0)).toBe(true);
    expect(await take(t0)).toBe(false);
    expect(await take(t0 + 500)).toBe(false);
    expect(await take(t0 + 1000)).toBe(true);
    expect(await take(t0 + 1000)).toBe(false);
    // Never refills past capacity
    expect(await take(t0 + 60_000)).toBe(true);
    expect(await take(t0 + 60_000)).toBe(true);
    expect(await take(t0 + 60_000)).toBe(true);
    expect(await take(t0 + 60_000)).toBe(false);
  });

  it("keeps users and events apart", async () => {
    const t = 5_000_000;
    for (let i = 0; i < 3; i++) await takeToken("test", "a", config, t);
    expect(await takeToken("test", "a", config, t)).toBe(false);
    expect(await takeToken("test", "b", config, t)).toBe(true);
    expect(await takeToken("other", "a", config, t)).toBe(true);
  });
});

describe("socket schemas", () => {
  it("strips unknown keys", () => {
    const res = parseSocketPayload("typing:start", {
      chatId: "0123456789abcdef01234567",
      extra: { $where: "1" },
    });
    expect(res).toEqual({ ok: true, data: { chatId: "0123456789abcdef01234567" } });
  });

  it("defaults the message type to text and trims content", () => {
    const res = parseSocketPayload("message:send", {
      chatId: "0123456789abcdef01234567",
      content: "  hi  ",
    });
    expect(res).toMatchObject({ ok: true, data: { type: "text", content: "hi" } });
  });
});

describe("directKeyFor", () => {
  it("is the same whichever way round", () => {
    expect(directKeyFor("b", "a")).toBe(directKeyFor("a", "b"));
  });
});

describe("ownedPublicIdFromUrl", async () => {
  const { ownedPublicIdFromUrl } = await import("../../services/upload.service.ts");

  it.each([
    [
      "https://res.cloudinary.com/demo/image/upload/v1712/chat-app/avatars/abc123.jpg",
      "chat-app/avatars/abc123",
    ],
    [
      "https://res.cloudinary.com/demo/image/upload/c_fill,w_400/v1/chat-app/group-avatars/g1.webp",
      "chat-app/group-avatars/g1",
    ],
  ])("extracts the id from %s", (url, id) => {
    expect(ownedPublicIdFromUrl(url)).toBe(id);
  });

  it.each([
    "",
    "not a url",
    "https://lh3.googleusercontent.com/a/photo.jpg",
    "https://res.cloudinary.com/other-cloud/image/upload/v1/chat-app/avatars/x.jpg",
    "https://res.cloudinary.com/demo/image/upload/v1/chat-app/messages/photo.jpg",
    "https://evil.example/demo/image/upload/v1/chat-app/avatars/x.jpg",
  ])("ignores %s", (url) => {
    expect(ownedPublicIdFromUrl(url)).toBeNull();
  });
});
