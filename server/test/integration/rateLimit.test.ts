import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import {
  createLoginRateLimiter,
  createGeneralRateLimiter,
  userOrIpKey,
} from "../../middlewares/rateLimiter.middleware.ts";
import { generateAccessToken } from "../../utils/token.ts";

// The real limiters skip in tests; these build fresh ones that don't.

const loginApp = () => {
  const app = express();
  app.use(express.json());
  app.post("/login", createLoginRateLimiter({ skipInTests: false }), (req, res) => {
    res.status(req.body.password === "right" ? 200 : 401).end();
  });
  return app;
};

describe("login rate limiter", () => {
  it("counts only failures, per email", async () => {
    const app = loginApp();
    for (let i = 0; i < 10; i++) {
      await request(app).post("/login").send({ email: "a@x.com", password: "wrong" });
    }
    const blocked = await request(app).post("/login").send({ email: "a@x.com", password: "right" });
    expect(blocked.status).toBe(429);

    // A different account from the same IP is unaffected
    const other = await request(app).post("/login").send({ email: "b@x.com", password: "right" });
    expect(other.status).toBe(200);
  });

  it("doesn't count successful logins", async () => {
    const app = loginApp();
    for (let i = 0; i < 15; i++) {
      const res = await request(app).post("/login").send({ email: "c@x.com", password: "right" });
      expect(res.status).toBe(200);
    }
  });

  it("treats email case-insensitively", async () => {
    const app = loginApp();
    for (let i = 0; i < 10; i++) {
      await request(app)
        .post("/login")
        .send({ email: i % 2 ? "D@X.com" : "d@x.com", password: "wrong" });
    }
    expect((await request(app).post("/login").send({ email: "d@x.com" })).status).toBe(429);
  });
});

describe("general rate limiter", () => {
  it("keys signed-in requests by user and others by IP", () => {
    const token = generateAccessToken({ userId: "u1", email: "u@x.com", sid: "s1" });
    const signedIn = { ip: "1.2.3.4", get: () => `Bearer ${token}` };
    const anon = { ip: "1.2.3.4", get: () => undefined };
    expect(userOrIpKey(signedIn as never)).toBe("user:u1");
    expect(userOrIpKey(anon as never)).toMatch(/^ip:/);
  });

  it("gives signed-in users a higher limit than anonymous IPs", async () => {
    const app = express();
    app.use(createGeneralRateLimiter({ skipInTests: false }));
    app.get("/", (_req, res) => res.end());

    const anon = await request(app).get("/");
    expect(anon.headers["ratelimit-policy"]).toMatch(/^120;/);

    const token = generateAccessToken({ userId: "u2", email: "u@x.com", sid: "s2" });
    const user = await request(app).get("/").set("Authorization", `Bearer ${token}`);
    expect(user.headers["ratelimit-policy"]).toMatch(/^600;/);
  });
});
