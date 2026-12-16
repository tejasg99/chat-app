import { describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import app from "../../app.ts";
import { redisClient } from "../../config/redis.ts";
import { createWebProxyGate } from "../../middlewares/webProxy.middleware.ts";
import { errorHandler } from "../../middlewares/error.middleware.ts";
import { beginLoginAttempt, LOGIN_LIMITS } from "../../services/loginThrottle.service.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser } from "../helpers/auth.ts";

useTestDb();

const { FREE_FAILURES, BASE_DELAY_MS, MAX_DELAY_MS, IP_LIMIT } = LOGIN_LIMITS;
const EMAIL = "target@example.com";
const T0 = 1_800_000_000_000;

/** Each attempt from its own address, as an attacker with many IPs would */
let nextIp = 0;
const freshIp = () => `10.${(nextIp >> 8) & 255}.${nextIp++ & 255}.7`;

const fail = async (n: number, email = EMAIL, now = T0) => {
  for (let i = 0; i < n; i++) await beginLoginAttempt(email, freshIp(), now);
};

describe("per-account login limit (S15)", () => {
  it("counts failures across IP addresses, with a delay that doubles up to a cap", async () => {
    await fail(FREE_FAILURES);

    let now = T0;
    let delay: number = BASE_DELAY_MS;
    for (let i = 0; i < 12; i++) {
      expect((await beginLoginAttempt(EMAIL, freshIp(), now)).retryAfterMs).toBe(delay);
      now += delay; // Waiting it out always earns another try: never a lockout
      expect((await beginLoginAttempt(EMAIL, freshIp(), now)).retryAfterMs).toBe(0);
      delay = Math.min(delay * 2, MAX_DELAY_MS);
    }
    expect(delay).toBe(MAX_DELAY_MS);
  });

  it("isn't fooled by parallel guesses", async () => {
    const attempts = await Promise.all(
      Array.from({ length: 40 }, () => beginLoginAttempt(EMAIL, freshIp(), T0)),
    );
    expect(attempts.filter((a) => a.retryAfterMs === 0)).toHaveLength(FREE_FAILURES);
  });

  it("doesn't slow other accounts, and treats the email case-insensitively", async () => {
    await fail(FREE_FAILURES);
    expect((await beginLoginAttempt("other@example.com", freshIp(), T0)).retryAfterMs).toBe(0);
    expect((await beginLoginAttempt(" Target@Example.com", freshIp(), T0)).retryAfterMs).toBe(
      BASE_DELAY_MS,
    );
  });

  it("starts over after a successful sign-in", async () => {
    await fail(FREE_FAILURES - 1);
    await (await beginLoginAttempt(EMAIL, freshIp(), T0)).succeed();
    expect((await beginLoginAttempt(EMAIL, freshIp(), T0)).retryAfterMs).toBe(0);
  });

  it("lets the owner in from an address they've used, while a stranger keeps failing", async () => {
    const home = freshIp();
    await (await beginLoginAttempt(EMAIL, home, T0)).succeed();

    await fail(FREE_FAILURES + 3);
    expect((await beginLoginAttempt(EMAIL, freshIp(), T0)).retryAfterMs).toBeGreaterThan(0);
    expect((await beginLoginAttempt(EMAIL, home, T0)).retryAfterMs).toBe(0);

    // That address isn't a free pass: it has the same limit, counted apart
    for (let i = 1; i < FREE_FAILURES; i++) await beginLoginAttempt(EMAIL, home, T0);
    expect((await beginLoginAttempt(EMAIL, home, T0)).retryAfterMs).toBeGreaterThan(0);
  });

  it("allows sign-in when Redis is down", async () => {
    const spy = vi.spyOn(redisClient, "exists").mockRejectedValueOnce(new Error("down"));
    expect((await beginLoginAttempt(EMAIL, freshIp(), T0)).retryAfterMs).toBe(0);
    spy.mockRestore();
  });

  it("stores no readable emails or addresses", async () => {
    await (await beginLoginAttempt(EMAIL, "203.0.113.9", T0)).succeed();
    await beginLoginAttempt(EMAIL, "203.0.113.10", T0);
    const keys = (await redisClient.keys("*")).join("\n");
    expect(keys).toContain("login:");
    expect(keys).not.toMatch(/target|203\.0/);
  });
});

describe("per-IP login limit (S15)", () => {
  const ip = "198.51.100.4";

  it("stops one address trying many accounts, and leaves other addresses alone", async () => {
    for (let i = 0; i < IP_LIMIT; i++) {
      expect((await beginLoginAttempt(`user${i}@example.com`, ip)).retryAfterMs).toBe(0);
    }
    expect((await beginLoginAttempt("one-more@example.com", ip)).retryAfterMs).toBeGreaterThan(0);
    expect((await beginLoginAttempt("one-more@example.com", freshIp())).retryAfterMs).toBe(0);
  });

  it("doesn't count successful sign-ins", async () => {
    for (let i = 0; i < IP_LIMIT + 5; i++) {
      const attempt = await beginLoginAttempt(`user${i}@example.com`, ip);
      expect(attempt.retryAfterMs).toBe(0);
      await attempt.succeed();
    }
  });
});

describe("POST /auth/login", () => {
  it("answers 429 with Retry-After after too many failures, even for the right password", async () => {
    const user = await createTestUser();
    const login = (password: string) =>
      request(app).post("/api/auth/login").send({ email: user.email, password });

    for (let i = 0; i < FREE_FAILURES; i++) expect((await login("wrong")).status).toBe(401);

    const res = await login(user.password);
    expect(res.status).toBe(429);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(res.body.message).toMatch(/Try again in \d+ seconds?\./);
  });

  it("treats an address with no account the same way", async () => {
    const login = () =>
      request(app).post("/api/auth/login").send({ email: "nobody@example.com", password: "x" });
    for (let i = 0; i < FREE_FAILURES; i++) expect((await login()).status).toBe(401);
    expect((await login()).status).toBe(429);
  });
});

describe("web proxy gate (S15)", () => {
  const SECRET = "a-long-shared-secret-for-this-test-only";
  const gated = (secret: string) => {
    const a = express();
    a.use("/api", createWebProxyGate(secret));
    a.get(["/api/x", "/health"], (_req, res) => {
      res.status(200).end();
    });
    a.use(errorHandler);
    return a;
  };

  it("refuses calls that skip the web app, forged IP or not", async () => {
    const a = gated(SECRET);
    await request(a).get("/api/x").expect(403);
    await request(a).get("/api/x").set("X-Forwarded-For", "1.2.3.4, 5.6.7.8").expect(403);
    await request(a).get("/api/x").set("X-Web-Proxy-Secret", "wrong").expect(403);
    await request(a).get("/api/x").set("X-Web-Proxy-Secret", SECRET).expect(200);
  });

  it("leaves the health check open", async () => {
    await request(gated(SECRET)).get("/health").expect(200);
  });

  it("is off when no secret is set", async () => {
    await request(gated("")).get("/api/x").expect(200);
  });
});
