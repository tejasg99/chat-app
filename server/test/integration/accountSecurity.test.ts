import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { Types } from "mongoose";
import app from "../../app.ts";
import { User } from "../../models/user.model.ts";
import { Session } from "../../models/session.model.ts";
import { ModerationLog } from "../../models/moderationLog.model.ts";
import { clearSentMail, sentMail } from "../../services/mail.service.ts";
import { SESSION_MAX_AGE_MS, REAUTH_WINDOW_MS } from "../../services/session.service.ts";
import { CHALLENGE_MAX_ATTEMPTS } from "../../services/twoFactor.service.ts";
import { currentStep, totpCode } from "../../utils/totp.ts";
import { useTestDb } from "../helpers/db.ts";
import {
  createTestUser,
  enableTwoFactorFor,
  getSetCookie,
  makeAdmin,
  type TestUser,
} from "../helpers/auth.ts";
import { authHeader, createDirectChat } from "../helpers/chat.ts";

// Milestone 11, account security: S25 (enumeration), S26 (passwords), S29 (login
// CSRF), S31 (sessions), S33 (moderation log) and two-step sign-in.

useTestDb();
beforeEach(() => clearSentMail());

const login = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  request(app).post("/api/auth/login").set(headers).send(body);

const signup = (body: Record<string, unknown>) => request(app).post("/api/auth/signup").send(body);

/** Moves a session's sign-in time into the past (raw driver: Mongoose won't touch createdAt) */
const ageSession = (user: TestUser, ms: number) =>
  Session.collection.updateOne(
    { _id: new Types.ObjectId(user.refreshToken.split(".")[0]) },
    { $set: { createdAt: new Date(Date.now() - ms) } },
  );

const mailsTo = (email: string, subject: RegExp) =>
  sentMail().filter((m) => m.to === email && subject.test(m.subject));

// ─── S29: login CSRF ──────────────────────────────────────────────────────────

describe("auth requests from other sites (S29)", () => {
  it("refuses a sign-in posted from an origin that isn't ours", async () => {
    const user = await createTestUser();
    const body = { email: user.email, password: user.password };
    expect((await login(body, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await login(body, { Origin: "http://localhost:3000" })).status).toBe(200);
    // Native apps send no Origin
    expect((await login(body)).status).toBe(200);
  });

  it("doesn't read HTML form posts at all", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/auth/login")
      .type("form")
      .send(`email=${encodeURIComponent(user.email)}&password=${user.password}`);
    expect(res.status).toBe(422);
  });
});

// ─── S26: passwords ───────────────────────────────────────────────────────────

describe("password rules (S26)", () => {
  it("needs 10 characters and refuses more than 72 bytes instead of cutting", async () => {
    const base = { name: "Pat", email: "pat@example.com" };
    expect((await signup({ ...base, password: "short1234" })).status).toBe(422);
    // 20 emoji: 40 UTF-16 units, but 80 bytes
    expect((await signup({ ...base, password: "🔑".repeat(20) })).status).toBe(422);
    expect((await signup({ ...base, password: "a".repeat(73) })).status).toBe(422);
    expect((await signup({ ...base, password: "a".repeat(72) })).status).toBe(202);
  });

  it("keeps old short passwords working until they're changed", async () => {
    const user = await createTestUser();
    await User.updateOne({ _id: user._id }, { $unset: { password: 1 } });
    const doc = await User.findById(user._id).select("+password");
    doc!.password = "abc123";
    await doc!.save();
    expect((await login({ email: user.email, password: "abc123" })).status).toBe(200);

    const change = await request(app)
      .post("/api/auth/change-password")
      .set(authHeader(user))
      .send({ currentPassword: "abc123", newPassword: "short" });
    expect(change.status).toBe(422);
  });
});

// ─── S25: enumeration ─────────────────────────────────────────────────────────

describe("no account enumeration (S25)", () => {
  it("answers sign-in the same for no account, a Google-only account and a wrong password", async () => {
    const withPassword = await createTestUser();
    const googleOnly = await createTestUser();
    await User.updateOne(
      { _id: googleOnly._id },
      { $unset: { password: 1 }, $set: { googleId: "g-only" } },
    );

    const answers = await Promise.all([
      login({ email: "nobody@example.com", password: "whatever-123" }),
      login({ email: googleOnly.email, password: "whatever-123" }),
      login({ email: withPassword.email, password: "whatever-123" }),
    ]);
    expect(new Set(answers.map((r) => r.status))).toEqual(new Set([401]));
    expect(new Set(answers.map((r) => r.body.message)).size).toBe(1);
  });

  it("spends a bcrypt comparison even when there's no account", async () => {
    const user = await createTestUser();
    const time = async (email: string) => {
      const start = performance.now();
      await login({ email, password: "whatever-123" });
      return performance.now() - start;
    };
    await time(user.email); // warm up
    const known = await time(user.email);
    const unknown = await time("nobody-at-all@example.com");
    // Without the dummy hash an unknown email answers ~50x faster
    expect(unknown).toBeGreaterThan(known * 0.4);
  });

  it("answers sign-up the same whether or not the address is taken", async () => {
    const taken = await createTestUser();
    const body = (email: string) => ({ name: "Someone", email, password: "a-long-password" });
    const [fresh, existing] = await Promise.all([
      signup(body("fresh@example.com")),
      signup(body(taken.email)),
    ]);
    expect(fresh.status).toBe(202);
    expect(existing.status).toBe(202);
    expect(existing.body).toEqual(fresh.body);
    expect(getSetCookie(fresh, "refreshToken")).toBeUndefined();

    // The owner hears about it instead, and nothing about their account changed
    await vi.waitFor(() => expect(mailsTo(taken.email, /already have/i)).toHaveLength(1));
    expect((await login({ email: taken.email, password: taken.password })).status).toBe(200);
  });

  it("makes a new account wait for its link before password sign-in", async () => {
    const email = "newbie@example.com";
    await signup({ name: "Newbie", email, password: "a-long-password" });
    const pending = await login({ email, password: "a-long-password" });
    expect(pending.status).toBe(401);
    // ...with the same answer as a wrong password
    expect(pending.body.message).toBe(
      (await login({ email: "nobody@example.com", password: "x" })).body.message,
    );

    let token = "";
    await vi.waitFor(() => {
      const mail = mailsTo(email, /verify/i)[0];
      expect(mail).toBeDefined();
      token = mail.text.match(/#token=([\w-]+)/)![1];
    });
    await request(app).post("/api/auth/verify-email").send({ token }).expect(200);
    expect((await login({ email, password: "a-long-password" })).status).toBe(200);
  });

  it("doesn't let a second sign-up change a pending account's password", async () => {
    const email = "squat@example.com";
    await signup({ name: "First", email, password: "first-password" });
    await signup({ name: "Second", email, password: "second-password" });
    await User.updateOne(
      { email },
      { $set: { emailVerified: true }, $unset: { pendingSignup: 1 } },
    );
    expect((await login({ email, password: "first-password" })).status).toBe(200);
    expect((await login({ email, password: "second-password" })).status).toBe(401);
  });
});

// ─── S31: sessions ────────────────────────────────────────────────────────────

describe("sessions (S31)", () => {
  it("puts no email in the access token and accepts only HS256", async () => {
    const user = await createTestUser();
    const payload = jwt.decode(user.accessToken) as Record<string, unknown>;
    expect(payload).not.toHaveProperty("email");
    expect(JSON.stringify(payload)).not.toContain(user.email);

    const { userId, sid } = payload as { userId: string; sid: string };
    const hs384 = jwt.sign({ userId, sid }, "test-access-secret", { algorithm: "HS384" });
    await request(app)
      .get("/api/users/me")
      .set(authHeader({ accessToken: hs384 }))
      .expect(401);
    const unsigned = jwt.sign({ userId, sid }, "", { algorithm: "none" });
    await request(app)
      .get("/api/users/me")
      .set(authHeader({ accessToken: unsigned }))
      .expect(401);
  });

  it("ends a session 90 days after sign-in, however active", async () => {
    const user = await createTestUser();
    await ageSession(user, SESSION_MAX_AGE_MS - 60_000);
    const res = await request(app)
      .post("/api/auth/refresh-token")
      .set("Cookie", user.refreshCookie);
    expect(res.status).toBe(200);
    const session = await Session.findById(user.refreshToken.split(".")[0]).lean();
    expect(session!.expiresAt.getTime()).toBeLessThanOrEqual(
      session!.createdAt.getTime() + SESSION_MAX_AGE_MS,
    );

    await ageSession(user, SESSION_MAX_AGE_MS + 1000);
    const cookie = `refreshToken=${getSetCookie(res, "refreshToken")!.value}`;
    expect((await request(app).post("/api/auth/refresh-token").set("Cookie", cookie)).status).toBe(
      401,
    );
    await request(app)
      .get("/api/users/me")
      .set(authHeader({ accessToken: res.body.data.accessToken }))
      .expect(401);
  });

  it("emails the owner about a sign-in from a new device, not a known one", async () => {
    const user = await createTestUser(); // the first device is recorded quietly
    await vi.waitFor(async () => {
      const doc = await User.findById(user._id).select("+knownDevices").lean();
      expect(doc?.knownDevices).toHaveLength(1);
    });
    const first = await login({ email: user.email, password: user.password });
    const device = getSetCookie(first, "deviceId")!.value;
    await vi.waitFor(() => expect(mailsTo(user.email, /new sign-in/i)).toHaveLength(1));

    clearSentMail();
    await login(
      { email: user.email, password: user.password },
      { Cookie: `deviceId=${device}` },
    ).expect(200);
    await new Promise((r) => setTimeout(r, 150));
    expect(mailsTo(user.email, /new sign-in/i)).toHaveLength(0);
  });

  it("needs a fresh password check to turn two-step off", async () => {
    const user = await createTestUser();
    await enableTwoFactorFor(user);
    await ageSession(user, REAUTH_WINDOW_MS + 1000);
    const disable = () => request(app).post("/api/auth/2fa/disable").set(authHeader(user)).send();

    const refused = await disable();
    expect(refused.status).toBe(403);
    expect(refused.body.data.errors).toEqual(["reauth_required"]);

    const wrong = await request(app)
      .post("/api/auth/reauth")
      .set(authHeader(user))
      .send({ password: "not-my-password" });
    expect(wrong.status).toBe(401);
    await request(app)
      .post("/api/auth/reauth")
      .set(authHeader(user))
      .send({ password: user.password })
      .expect(200);
    expect((await disable()).status).toBe(200);
    await vi.waitFor(() => expect(mailsTo(user.email, /turned off/i)).toHaveLength(1));
  });

  it("makes a Google-only account confirm with Google before deleting it", async () => {
    const user = await createTestUser();
    await User.updateOne({ _id: user._id }, { $unset: { password: 1 }, $set: { googleId: "g-x" } });
    await ageSession(user, REAUTH_WINDOW_MS + 1000);

    const refused = await request(app).delete("/api/users/me").set(authHeader(user)).send({});
    expect(refused.status).toBe(403);
    expect(refused.body.data.errors).toEqual(["reauth_required"]);

    // What the Google reauth callback records
    await Session.updateOne({ _id: user.refreshToken.split(".")[0] }, { reauthAt: new Date() });
    await request(app).delete("/api/users/me").set(authHeader(user)).send({}).expect(200);
  });
});

// ─── Two-step sign-in ─────────────────────────────────────────────────────────

describe("two-step sign-in", () => {
  const code = (secret: string, offset = 0) => totpCode(secret, currentStep() + offset);
  const verify = (body: Record<string, unknown>) =>
    request(app).post("/api/auth/2fa/verify").send(body);

  const challengeFor = async (user: TestUser): Promise<string> => {
    const res = await login({ email: user.email, password: user.password });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ twoFactorRequired: true, challengeToken: expect.any(String) });
    expect(getSetCookie(res, "refreshToken")).toBeUndefined();
    return res.body.data.challengeToken;
  };

  it("sets up with a QR code and turns on only with a right code", async () => {
    const user = await createTestUser();
    const setup = await request(app).post("/api/auth/2fa/setup").set(authHeader(user)).send();
    expect(setup.body.data.qrCode).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(setup.body.data.otpauthUri).toContain(`secret=${setup.body.data.secret}`);

    const enable = (c: string) =>
      request(app).post("/api/auth/2fa/enable").set(authHeader(user)).send({ code: c });
    expect((await enable("000000")).status).toBe(400);
    const ok = await enable(code(setup.body.data.secret));
    expect(ok.status).toBe(200);
    expect(ok.body.data.recoveryCodes).toHaveLength(10);

    // The secret is stored sealed, never as given
    const doc = await User.findById(user._id).select("+twoFactor").lean();
    expect(doc!.twoFactor!.secret).not.toContain(setup.body.data.secret);
    const me = await request(app).get("/api/users/me").set(authHeader(user));
    expect(me.body.data.twoFactorEnabled).toBe(true);
    expect(me.body.data).not.toHaveProperty("twoFactor");
  });

  it("asks for a code after the password, and each code works once", async () => {
    const user = await createTestUser();
    const secret = await enableTwoFactorFor(user);

    const challengeToken = await challengeFor(user);
    // The enable call used this step's code: the same code is refused
    expect((await verify({ challengeToken, code: code(secret) })).status).toBe(401);
    const res = await verify({ challengeToken, code: code(secret, 1) });
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(getSetCookie(res, "refreshToken")).toBeDefined();
    const session = await Session.findOne({ user: user._id }).sort({ createdAt: -1 }).lean();
    expect(session!.twoFactorAt).toBeInstanceOf(Date);

    // The challenge is spent
    expect((await verify({ challengeToken, code: code(secret, 1) })).status).toBe(401);
  });

  it("takes a recovery code once instead", async () => {
    const user = await createTestUser();
    const setup = await request(app).post("/api/auth/2fa/setup").set(authHeader(user)).send();
    const enabled = await request(app)
      .post("/api/auth/2fa/enable")
      .set(authHeader(user))
      .send({ code: code(setup.body.data.secret) });
    const recovery: string = enabled.body.data.recoveryCodes[0];

    const first = await verify({
      challengeToken: await challengeFor(user),
      recoveryCode: recovery.toUpperCase(),
    });
    expect(first.status).toBe(200);
    const again = await verify({
      challengeToken: await challengeFor(user),
      recoveryCode: recovery,
    });
    expect(again.status).toBe(401);
  });

  it(`burns a challenge after ${CHALLENGE_MAX_ATTEMPTS} wrong codes`, async () => {
    const user = await createTestUser();
    const secret = await enableTwoFactorFor(user);
    const challengeToken = await challengeFor(user);
    for (let i = 0; i < CHALLENGE_MAX_ATTEMPTS; i++) {
      expect((await verify({ challengeToken, code: "000000" })).status).toBe(401);
    }
    expect((await verify({ challengeToken, code: code(secret, 1) })).status).toBe(429);
    expect((await verify({ challengeToken, code: code(secret, 1) })).status).toBe(401);
  });

  it("is required for admin tools, and admins can't turn it off", async () => {
    const admin = await createTestUser();
    await User.updateOne({ _id: admin._id }, { role: "admin" });
    const reports = () => request(app).get("/api/reports").set(authHeader(admin));
    const refused = await reports();
    expect(refused.status).toBe(403);
    expect(refused.body.data.errors).toEqual(["two_factor_required"]);

    await enableTwoFactorFor(admin);
    expect((await reports()).status).toBe(200);
    const off = await request(app).post("/api/auth/2fa/disable").set(authHeader(admin)).send();
    expect(off.status).toBe(400);
  });

  it("refuses admin tools to an admin session that skipped two-step", async () => {
    const admin = await createTestUser();
    await makeAdmin(admin);
    // A session from before two-step was turned on
    await Session.updateMany({ user: admin._id }, { $unset: { twoFactorAt: 1 } });
    expect((await request(app).get("/api/reports").set(authHeader(admin))).status).toBe(403);
  });
});

// ─── S33: moderation log ──────────────────────────────────────────────────────

describe("moderation log (S33)", () => {
  const setup = async () => {
    const [admin, a, b] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    await makeAdmin(admin);
    await createDirectChat(a, b);
    const report = await request(app)
      .post("/api/reports")
      .set(authHeader(a))
      .send({ targetType: "user", targetId: b._id, reason: "spam" })
      .expect(201);
    return { admin, a, b, reportId: report.body.data._id as string };
  };

  it("needs a reason to ban, and records who, what, when and why", async () => {
    const { admin, b, reportId } = await setup();
    const ban = (body: Record<string, unknown>) =>
      request(app).post(`/api/admin/users/${b._id}/ban`).set(authHeader(admin)).send(body);
    expect((await ban({})).status).toBe(422);
    await ban({ reason: "Spam in three groups" }).expect(200);
    await request(app)
      .patch(`/api/reports/${reportId}`)
      .set(authHeader(admin))
      .send({ status: "resolved", note: "Banned" })
      .expect(200);

    const log = await request(app).get("/api/admin/log").set(authHeader(admin)).expect(200);
    expect(log.body.data.entries).toEqual([
      expect.objectContaining({
        action: "report_status_changed",
        actor: { _id: admin._id, name: admin.name },
        reason: "Banned",
        detail: "pending → resolved",
      }),
      expect.objectContaining({
        action: "user_banned",
        actor: { _id: admin._id, name: admin.name },
        targetId: b._id,
        targetLabel: b.name,
        reason: "Spam in three groups",
        createdAt: expect.any(String),
      }),
    ]);
  });

  it("can't be edited or deleted through the app's models", async () => {
    const { admin, b } = await setup();
    await request(app)
      .post(`/api/admin/users/${b._id}/ban`)
      .set(authHeader(admin))
      .send({ reason: "Spam" })
      .expect(200);
    await expect(ModerationLog.updateOne({}, { reason: "nothing" })).rejects.toThrow(/append-only/);
    await expect(ModerationLog.deleteMany({})).rejects.toThrow(/append-only/);
    const entry = await ModerationLog.findOne();
    entry!.reason = "rewritten";
    await expect(entry!.save()).rejects.toThrow(/append-only/);
  });

  it("hides reporter emails until an admin opens one, which is logged", async () => {
    const { admin, a, reportId } = await setup();
    const list = await request(app).get("/api/reports").set(authHeader(admin)).expect(200);
    expect(JSON.stringify(list.body.data)).not.toContain(a.email);

    const reveal = (body: Record<string, unknown>) =>
      request(app)
        .post(`/api/admin/reports/${reportId}/reporter`)
        .set(authHeader(admin))
        .send(body);
    expect((await reveal({})).status).toBe(422);
    const opened = await reveal({ reason: "Need more detail from them" });
    expect(opened.body.data).toEqual({ email: a.email });

    const log = await request(app).get("/api/admin/log").set(authHeader(admin));
    expect(log.body.data.entries[0]).toMatchObject({
      action: "reporter_revealed",
      reason: "Need more detail from them",
    });
  });

  it("is for admins only", async () => {
    const user = await createTestUser();
    await request(app).get("/api/admin/log").set(authHeader(user)).expect(403);
  });
});
