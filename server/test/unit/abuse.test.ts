import { afterEach, describe, expect, it, vi } from "vitest";
import type { IncomingMessage } from "http";
import type { Options } from "express-rate-limit";
import { redisClient } from "../../config/redis.ts";
import { RedisRateLimitStore } from "../../middlewares/rateLimitStore.ts";
import { createClientIp, socketTrustFor, type TrustProxy } from "../../utils/clientIp.ts";
import { isObjectId } from "../../utils/objectId.ts";

afterEach(() => vi.restoreAllMocks());

describe("client address of a socket", () => {
  const ip = (trust: TrustProxy, forwarded?: string, remote = "10.0.0.1") =>
    createClientIp(trust)({
      headers: forwarded ? { "x-forwarded-for": forwarded } : {},
      socket: { remoteAddress: remote },
      connection: { remoteAddress: remote },
    } as unknown as IncomingMessage);

  it("counts hops back from the server, so made-up entries are never reached", () => {
    expect(ip(1, "6.6.6.6, 203.0.113.7")).toBe("203.0.113.7");
    expect(ip(0, "6.6.6.6")).toBe("10.0.0.1");
    expect(ip(1)).toBe("10.0.0.1");
  });

  it("trusts named ranges only", () => {
    expect(ip("loopback", "203.0.113.7", "127.0.0.1")).toBe("203.0.113.7");
    expect(ip("loopback", "203.0.113.7", "198.51.100.1")).toBe("198.51.100.1");
    expect(ip(false, "203.0.113.7")).toBe("10.0.0.1");
  });

  it("is one hop closer than REST, which comes through the web app", () => {
    expect([2, 1, 0].map(socketTrustFor)).toEqual([1, 0, 0]);
    expect(socketTrustFor("loopback")).toBe("loopback");
  });
});

describe("isObjectId", () => {
  it("takes 24 hex characters and nothing else", () => {
    expect(isObjectId("0123456789abcdef01234567")).toBe(true);
    for (const bad of ["twelve-chars", "", "0123456789abcdef0123456g", 12, null, { $ne: null }]) {
      expect(isObjectId(bad)).toBe(false);
    }
  });
});

describe("HTTP rate limit store", () => {
  const store = (name = "test") => {
    const s = new RedisRateLimitStore(name);
    s.init({ windowMs: 60_000 } as Options);
    return s;
  };

  it("shares counts between API nodes, and keeps limiters apart", async () => {
    const [a, b] = [store(), store()];
    await a.increment("k");
    const second = await b.increment("k");
    expect(second.totalHits).toBe(2);
    expect(second.resetTime!.getTime()).toBeGreaterThan(Date.now());
    expect((await store("another").increment("k")).totalHits).toBe(1);

    await a.decrement("k");
    expect((await b.increment("k")).totalHits).toBe(2);
    await a.resetKey("k");
    expect((await b.increment("k")).totalHits).toBe(1);
  });

  it("starts the window at the first hit and doesn't extend it", async () => {
    const s = store();
    await s.increment("k");
    const [key] = await redisClient.keys("rl:http:test:*");
    await redisClient.pexpire(key, 5_000);
    await s.increment("k");
    expect(await redisClient.pttl(key)).toBeLessThanOrEqual(5_000);
  });

  it("doesn't keep addresses or emails readable", async () => {
    await store().increment("203.0.113.7|someone@example.com");
    expect((await redisClient.keys("*")).join()).not.toMatch(/203\.0|someone/);
  });

  it("counts in memory while Redis is down", async () => {
    vi.spyOn(redisClient, "eval").mockRejectedValue(new Error("down"));
    const s = store();
    await s.increment("k");
    expect((await s.increment("k")).totalHits).toBe(2);
    await s.decrement("k");
    expect((await s.increment("k")).totalHits).toBe(2);
  });
});
