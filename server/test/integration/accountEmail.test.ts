import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { AuthToken } from "../../models/authToken.model.ts";
import { User } from "../../models/user.model.ts";
import { clearSentMail, lastMailTo, sentMail } from "../../services/mail.service.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { authHeader } from "../helpers/chat.ts";

// Email verification and password reset (Milestone 11, S11): single-use links,
// bound to the address they were sent to, that expire. Unverified accounts can
// sign in but can't reach anyone new.

useTestDb();

beforeEach(() => clearSentMail());

/** The newest email to this address whose subject matches */
const newestMail = (email: string, subject: RegExp) =>
  [...sentMail()].reverse().find((m) => m.to === email && subject.test(m.subject));

/** Waits for the (background) email to this address and returns its link token */
const tokenMailedTo = async (email: string, subject: RegExp): Promise<string> => {
  let token = "";
  await vi.waitFor(() => {
    const mail = newestMail(email, subject);
    expect(mail).toBeDefined();
    token = mail!.text.match(/#token=([A-Za-z0-9_-]+)/)![1];
  });
  return token;
};

const verificationToken = (email: string) => tokenMailedTo(email, /verify/i);
const resetToken = (email: string) => tokenMailedTo(email, /reset/i);

const verify = (token: string) => request(app).post("/api/auth/verify-email").send({ token });

const me = async (user: TestUser) =>
  (await request(app).get("/api/users/me").set(authHeader(user))).body.data;

describe("email verification", () => {
  it("emails a link at sign-up that verifies the address once", async () => {
    const user = await createTestUser({ verified: false });
    expect((await me(user)).emailVerified).toBe(false);

    const token = await verificationToken(user.email);
    const mail = newestMail(user.email, /verify/i)!;
    expect(mail.text).toContain("http://localhost:3000/verify-email#token=");
    // Only a hash is stored
    expect(await AuthToken.countDocuments({ tokenHash: token })).toBe(0);

    const res = await verify(token);
    expect(res.status).toBe(200);
    expect(res.body.data.user.emailVerified).toBe(true);
    expect((await me(user)).emailVerified).toBe(true);

    // Single use
    expect((await verify(token)).status).toBe(400);
  });

  it("refuses expired and made-up links", async () => {
    const user = await createTestUser({ verified: false });
    const token = await verificationToken(user.email);
    await AuthToken.updateMany({}, { expiresAt: new Date(Date.now() - 1000) });

    expect((await verify(token)).status).toBe(400);
    expect((await verify("x".repeat(43))).status).toBe(400);
    expect((await verify("not a token")).status).toBe(400);
    expect((await me(user)).emailVerified).toBe(false);
  });

  it("only verifies the address the link was sent to", async () => {
    const user = await createTestUser({ verified: false });
    const token = await verificationToken(user.email);
    await User.updateOne({ _id: user._id }, { email: `changed-${user.email}` });

    expect((await verify(token)).status).toBe(400);
  });

  it("sends a link on sign-in to accounts that aren't verified yet", async () => {
    const user = await createTestUser({ verified: false });
    await verificationToken(user.email);
    clearSentMail();

    await request(app).post("/api/auth/login").send({ email: user.email, password: user.password });
    await verificationToken(user.email);

    const verified = await createTestUser();
    await verificationToken(verified.email); // sent at sign-up, before the test marked it verified
    clearSentMail();
    await request(app)
      .post("/api/auth/login")
      .send({ email: verified.email, password: verified.password });
    await new Promise((r) => setTimeout(r, 100));
    // (A new-device alert may go out: supertest has no cookie jar, so each sign-in is a new browser)
    expect(sentMail().filter((m) => /verify/i.test(m.subject))).toHaveLength(0);
  });

  it("resends on request, at most 3 links an hour", async () => {
    // Sign-up sent the first, the helper's sign-in (as an unverified account) the second
    const user = await createTestUser({ verified: false });
    await vi.waitFor(async () =>
      expect(await AuthToken.countDocuments({ user: user._id })).toBe(2),
    );
    const resend = () =>
      request(app).post("/api/auth/verify-email/resend").set(authHeader(user)).send();

    expect((await resend()).status).toBe(200);
    expect((await resend()).status).toBe(429);
    expect(await AuthToken.countDocuments({ user: user._id })).toBe(3);

    // Any of them works, and verifying burns the rest
    const token = await verificationToken(user.email);
    expect((await verify(token)).status).toBe(200);
    expect(await AuthToken.countDocuments({ user: user._id })).toBe(0);
    expect((await resend()).body.data).toEqual({ emailVerified: true });
  });

  it("keeps unverified accounts from reaching new people", async () => {
    const [unverified, other] = await Promise.all([
      createTestUser({ name: "Quinn Unverified", verified: false }),
      createTestUser({ name: "Quinn Verified" }),
    ]);

    const dm = await request(app)
      .post("/api/chats/direct")
      .set(authHeader(unverified))
      .send({ targetUserId: other._id });
    expect(dm.status).toBe(403);
    expect(dm.body.message).toBe("Verify your email address first");

    const group = await request(app)
      .post("/api/chats/group")
      .set(authHeader(unverified))
      .send({ name: "Mine", memberIds: [other._id] });
    expect(group.status).toBe(403);

    const search = await request(app).get("/api/users/search?q=Quinn").set(authHeader(unverified));
    expect(search.status).toBe(403);

    // ...and nobody can find them
    const found = await request(app).get("/api/users/search?q=Quinn").set(authHeader(other));
    expect(found.status).toBe(200);
    expect(found.body.data.map((u: { _id: string }) => u._id)).not.toContain(unverified._id);

    // Verifying lifts all of it
    await verify(await verificationToken(unverified.email));
    const after = await request(app)
      .post("/api/chats/direct")
      .set(authHeader(unverified))
      .send({ targetUserId: other._id });
    expect(after.status).toBe(201);
  });
});

describe("password reset", () => {
  const forgot = (email: string) => request(app).post("/api/auth/forgot-password").send({ email });
  const reset = (token: string, password: string) =>
    request(app).post("/api/auth/reset-password").send({ token, password });

  it("answers the same whether or not the address has an account", async () => {
    const user = await createTestUser();
    const known = await forgot(user.email);
    const unknown = await forgot("nobody-here@example.com");

    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(known.body);

    await resetToken(user.email);
    expect(lastMailTo("nobody-here@example.com")).toBeUndefined();
  });

  it("sets the new password, ends every session and burns the link", async () => {
    const user = await createTestUser();
    await forgot(user.email);
    const token = await resetToken(user.email);

    const res = await reset(token, "brand-new-password");
    expect(res.status).toBe(200);

    // Every session is over: access tokens and refresh tokens alike
    expect((await request(app).get("/api/users/me").set(authHeader(user))).status).toBe(401);
    const refresh = await request(app)
      .post("/api/auth/refresh-token")
      .set("Cookie", user.refreshCookie);
    expect(refresh.status).toBe(401);

    const login = (password: string) =>
      request(app).post("/api/auth/login").send({ email: user.email, password });
    expect((await login(user.password)).status).toBe(401);
    expect((await login("brand-new-password")).status).toBe(200);

    expect((await reset(token, "another-password")).status).toBe(400);
  });

  it("counts as verifying the email, and takes the account from whoever signed up with it", async () => {
    // Someone signed up with an address that isn't theirs
    const squatter = await createTestUser({ verified: false });

    // The address's real owner resets the password from their inbox
    await forgot(squatter.email);
    await reset(await resetToken(squatter.email), "owners-password-1");

    expect((await request(app).get("/api/users/me").set(authHeader(squatter))).status).toBe(401);
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: squatter.email, password: "owners-password-1" });
    expect(login.body.data.user.emailVerified).toBe(true);
  });

  it("refuses expired links and weak passwords", async () => {
    const user = await createTestUser();
    await forgot(user.email);
    const token = await resetToken(user.email);

    expect((await reset(token, "short")).status).toBe(422);

    await AuthToken.updateMany({}, { expiresAt: new Date(Date.now() - 1000) });
    expect((await reset(token, "long-enough-password")).status).toBe(400);
  });

  it("can't be used to verify an email, or the other way round", async () => {
    const user = await createTestUser({ verified: false });
    const verifyToken = await verificationToken(user.email);
    await forgot(user.email);
    const reset1 = await resetToken(user.email);

    expect((await verify(reset1)).status).toBe(400);
    expect((await reset(verifyToken, "long-enough-password")).status).toBe(400);
  });

  it("sends at most 3 reset emails an hour to one account", async () => {
    const user = await createTestUser();
    const resets = () => sentMail().filter((m) => /reset/i.test(m.subject)).length;
    for (let i = 0; i < 5; i++) {
      expect((await forgot(user.email)).status).toBe(200);
      // One at a time: each request's email goes out in the background
      await vi.waitFor(() => expect(resets()).toBe(Math.min(i + 1, 3)));
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(await AuthToken.countDocuments({ user: user._id, purpose: "reset_password" })).toBe(3);
  });
});
