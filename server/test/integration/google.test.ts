import crypto from "crypto";
import { describe, it, expect } from "vitest";
import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, loginAgain } from "../helpers/auth.ts";
import { authHeader } from "../helpers/chat.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import { createSession } from "../../services/session.service.ts";
import { googleAuthService, createMobileAuthCode } from "../../services/auth.service.ts";
import { googleStart, verifyGoogleState } from "../../controllers/auth.controller.ts";
import { User } from "../../models/user.model.ts";

useTestDb();
const { connect } = useSocketServer();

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

describe("account pre-hijacking (S11)", () => {
  const VICTIM = "victim@example.com";

  it("shuts out whoever signed up with the address before its owner did", async () => {
    const attacker = await createTestUser({
      email: VICTIM,
      password: "attacker-pass",
      verified: false,
    });
    const attackerSocket = await connect(attacker);
    const cut = new Promise((resolve) => attackerSocket.once("disconnect", resolve));

    const owner = await googleAuthService(profile({ email: VICTIM }));
    expect(String(owner._id)).toBe(attacker._id);

    // The open session, its refresh token, the password and the live socket are all dead
    await cut;
    await request(app).get("/api/users/me").set(authHeader(attacker)).expect(401);
    await request(app)
      .post("/api/auth/refresh-token")
      .set("Cookie", attacker.refreshCookie)
      .expect(401);
    await expect(loginAgain(attacker)).rejects.toThrow("login failed: 401");
    const saved = await User.findById(attacker._id).select("+password").lean();
    expect(saved).toMatchObject({ googleId: "g-123", emailVerified: true });
    expect(saved!.password).toBeUndefined();
  });

  it("does the same for accounts that were linked before the fix", async () => {
    const attacker = await createTestUser({
      email: VICTIM,
      password: "attacker-pass",
      verified: false,
    });
    await User.updateOne({ _id: attacker._id }, { googleId: "g-123" });

    await googleAuthService(profile({ email: VICTIM }));
    await request(app).get("/api/users/me").set(authHeader(attacker)).expect(401);
    await expect(loginAgain(attacker)).rejects.toThrow("login failed: 401");
  });

  it("keeps the password and sessions of an account whose email was verified", async () => {
    const user = await createTestUser({ email: "mine@example.com" });
    await User.updateOne({ _id: user._id }, { emailVerified: true });

    await googleAuthService(profile({ email: "mine@example.com" }));
    await request(app).get("/api/users/me").set(authHeader(user)).expect(200);
    await loginAgain(user);
  });

  it("doesn't end a Google user's other sessions on every sign-in", async () => {
    await createTestUser({ email: "mine@example.com", verified: false });
    const user = await googleAuthService(profile({ email: "mine@example.com" }));
    const session = await createSession(user, { platform: "web", userAgent: "", ip: "" });

    await googleAuthService(profile({ email: "mine@example.com" }));
    await request(app).get("/api/users/me").set(authHeader(session)).expect(200);
  });

  it("allows one account per Google login, and any number without one", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await User.updateOne({ _id: a._id }, { googleId: "g-same" });
    await expect(User.updateOne({ _id: b._id }, { googleId: "g-same" })).rejects.toMatchObject({
      code: 11000,
    });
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

describe("POST /auth/google/exchange (mobile one-time code with PKCE)", () => {
  const verifier = "v".repeat(20) + "-verifier-kept-by-the-app-0123456789";
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");

  it("trades a code and its verifier for tokens exactly once", async () => {
    const user = await createTestUser();
    const code = await createMobileAuthCode(user._id, challenge);
    const exchange = () =>
      request(app).post("/api/auth/google/exchange").send({ code, codeVerifier: verifier });

    const res = await exchange();
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(res.body.data.refreshToken).toEqual(expect.any(String));
    expect(res.body.data.user._id).toBe(user._id);

    expect((await exchange()).status).toBe(401);
  });

  it("refuses a caught code without the app's verifier (S31)", async () => {
    const user = await createTestUser();
    const code = await createMobileAuthCode(user._id, challenge);
    const res = await request(app)
      .post("/api/auth/google/exchange")
      .send({ code, codeVerifier: "w".repeat(43) });
    expect(res.status).toBe(401);
    // The code is burnt: the real app can't be raced into a second try either
    expect(
      (await request(app).post("/api/auth/google/exchange").send({ code, codeVerifier: verifier }))
        .status,
    ).toBe(401);
  });

  it("requires a verifier", async () => {
    const res = await request(app)
      .post("/api/auth/google/exchange")
      .send({ code: "x".repeat(43) });
    expect(res.status).toBe(422);
  });

  it("rejects unknown codes", async () => {
    const res = await request(app)
      .post("/api/auth/google/exchange")
      .send({ code: "x".repeat(43), codeVerifier: verifier });
    expect(res.status).toBe(401);
  });

  it("won't start a mobile sign-in without a PKCE challenge", async () => {
    // Google is off in tests, so check the controller directly
    const res = await request(googleStartApp()).get("/start?platform=mobile");
    expect(res.headers.location).toBe("chat2vent://auth/success?error=google_pkce");
  });
});

function googleStartApp() {
  const a = express();
  a.get("/start", googleStart);
  return a;
}
