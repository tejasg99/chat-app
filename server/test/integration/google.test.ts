import { describe, it, expect } from "vitest";
import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser } from "../helpers/auth.ts";
import { googleAuthService, createMobileAuthCode } from "../../services/auth.service.ts";
import { verifyGoogleState } from "../../controllers/auth.controller.ts";
import { User } from "../../models/user.model.ts";

useTestDb();

const profile = (overrides: Partial<Parameters<typeof googleAuthService>[0]> = {}) => ({
  googleId: "g-123",
  email: "google@example.com",
  emailVerified: true,
  name: "Google User",
  ...overrides,
});

describe("googleAuthService", () => {
  it("creates a new user for a verified Google email", async () => {
    const user = await googleAuthService(profile());
    expect(user.email).toBe("google@example.com");
    expect(user.googleId).toBe("g-123");
  });

  it("returns the same user on later sign-ins", async () => {
    const a = await googleAuthService(profile());
    const b = await googleAuthService(profile({ email: "renamed@example.com" }));
    expect(String(b._id)).toBe(String(a._id));
  });

  it("links a verified Google login to an existing email account", async () => {
    const existing = await createTestUser({ email: "linkme@example.com" });
    const user = await googleAuthService(profile({ email: "linkme@example.com" }));
    expect(String(user._id)).toBe(existing._id);
    expect((await User.findById(existing._id).lean())!.googleId).toBe("g-123");
  });

  it("refuses to link when Google hasn't verified the email", async () => {
    const existing = await createTestUser({ email: "victim@example.com" });
    await expect(
      googleAuthService(profile({ email: "victim@example.com", emailVerified: false })),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect((await User.findById(existing._id).lean())!.googleId).toBeUndefined();
  });

  it("refuses to create an account from an unverified email", async () => {
    await expect(googleAuthService(profile({ emailVerified: false }))).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("refuses an email already linked to another Google account", async () => {
    await googleAuthService(profile());
    await expect(googleAuthService(profile({ googleId: "g-other" }))).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it("refuses banned users", async () => {
    const user = await googleAuthService(profile());
    await User.updateOne({ _id: user._id }, { isBlocked: true });
    await expect(googleAuthService(profile())).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe("OAuth state check", () => {
  const stateApp = () => {
    const a = express();
    a.use(cookieParser());
    a.get("/cb", verifyGoogleState, (_req, res) => res.json({ platform: res.locals.platform }));
    return a;
  };

  it("passes when the state matches the cookie", async () => {
    const res = await request(stateApp())
      .get("/cb?state=web.abc123")
      .set("Cookie", "oauth_state=web.abc123");
    expect(res.status).toBe(200);
    expect(res.body.platform).toBe("web");
  });

  it("carries the mobile platform through", async () => {
    const res = await request(stateApp())
      .get("/cb?state=mobile.xyz")
      .set("Cookie", "oauth_state=mobile.xyz");
    expect(res.body.platform).toBe("mobile");
  });

  it("redirects to login when the cookie is missing", async () => {
    const res = await request(stateApp()).get("/cb?state=web.abc123");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("http://localhost:3000/login?error=google_state");
  });

  it("redirects when the state was tampered with", async () => {
    const res = await request(stateApp())
      .get("/cb?state=web.attacker")
      .set("Cookie", "oauth_state=web.abc123");
    expect(res.status).toBe(302);
  });

  it("sends a mobile failure back to the app", async () => {
    const res = await request(stateApp()).get("/cb?state=mobile.zzz");
    expect(res.headers.location).toBe("chat2vent://auth/success?error=google_state");
  });
});

describe("POST /auth/google/exchange (mobile one-time code)", () => {
  it("trades a code for tokens exactly once", async () => {
    const user = await createTestUser();
    const code = await createMobileAuthCode(user._id);

    const res = await request(app).post("/api/auth/google/exchange").send({ code });
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(res.body.data.refreshToken).toEqual(expect.any(String));
    expect(res.body.data.user._id).toBe(user._id);

    const again = await request(app).post("/api/auth/google/exchange").send({ code });
    expect(again.status).toBe(401);
  });

  it("rejects unknown codes", async () => {
    const res = await request(app)
      .post("/api/auth/google/exchange")
      .send({ code: "x".repeat(43) });
    expect(res.status).toBe(401);
  });
});
