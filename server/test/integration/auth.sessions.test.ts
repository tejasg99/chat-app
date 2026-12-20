import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, getSetCookie, loginAgain } from "../helpers/auth.ts";
import { Session } from "../../models/session.model.ts";
import { User } from "../../models/user.model.ts";
import { ROTATION_GRACE_MS } from "../../services/session.service.ts";

useTestDb();

const refresh = (cookie: string) =>
  request(app).post("/api/auth/refresh-token").set("Cookie", cookie);

const me = (accessToken: string) =>
  request(app).get("/api/users/me").set("Authorization", `Bearer ${accessToken}`);

afterEach(() => {
  vi.useRealTimers();
});

describe("signup / login cookies", () => {
  it("sets a path-scoped httpOnly refresh cookie and a session hint, but no access-token cookie", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: user.email, password: user.password });

    expect(res.status).toBe(200);
    const refreshCookie = getSetCookie(res, "refreshToken")!;
    expect(refreshCookie.raw).toMatch(/HttpOnly/i);
    expect(refreshCookie.raw).toMatch(/Path=\/api\/auth/);
    expect(refreshCookie.raw).toMatch(/SameSite=Lax/i);

    const hint = getSetCookie(res, "hasSession")!;
    expect(hint.value).toBe("1");
    expect(hint.raw).not.toMatch(/HttpOnly/i);
    expect(hint.raw).toMatch(/Path=\//);

    expect(getSetCookie(res, "accessToken")).toBeUndefined();
    // Web clients never get the refresh token in the body
    expect(res.body.data.refreshToken).toBeUndefined();
    expect(res.body.data.accessToken).toEqual(expect.any(String));
  });

  it("stores only a hash of the refresh token", async () => {
    const user = await createTestUser();
    const [sessionId, secret] = user.refreshToken.split(".");
    const session = await Session.findById(sessionId).lean();
    expect(session).not.toBeNull();
    expect(session!.tokenHash).not.toContain(secret);
    expect(session!.tokenHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("returns the refresh token in the body for mobile clients", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/auth/login")
      .set("X-Client-Type", "mobile")
      .send({ email: user.email, password: user.password });
    expect(res.status).toBe(200);
    expect(res.body.data.refreshToken).toMatch(/^[a-f0-9]{24}\./);
  });
});

describe("POST /auth/refresh-token", () => {
  it("rotates the refresh token and returns a working access token with the user", async () => {
    const user = await createTestUser();
    const res = await refresh(user.refreshCookie);

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(user.email);
    const rotated = getSetCookie(res, "refreshToken")!.value;
    expect(rotated).not.toBe(user.refreshToken);
    // Same session, new secret
    expect(rotated.split(".")[0]).toBe(user.refreshToken.split(".")[0]);

    expect((await me(res.body.data.accessToken)).status).toBe(200);
  });

  it("accepts the token from the body for mobile clients", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/auth/refresh-token")
      .set("X-Client-Type", "mobile")
      .send({ refreshToken: user.refreshToken });
    expect(res.status).toBe(200);
    expect(res.body.data.refreshToken).toEqual(expect.any(String));
  });

  it("never puts a token that came from the cookie in the body (S16)", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/auth/refresh-token")
      .set("Cookie", user.refreshCookie)
      .set("X-Client-Type", "mobile");
    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty("refreshToken");
    // The cookie still rotated
    expect(getSetCookie(res, "refreshToken")!.value).not.toBe(user.refreshToken);
  });

  it("uses the body's token when a native client's stack attaches an old cookie too", async () => {
    const [user, other] = await Promise.all([createTestUser(), createTestUser()]);
    const res = await request(app)
      .post("/api/auth/refresh-token")
      .set("Cookie", other.refreshCookie)
      .set("X-Client-Type", "mobile")
      .send({ refreshToken: user.refreshToken });
    expect(res.status).toBe(200);
    expect(res.body.data.user._id).toBe(user._id);
    expect(res.body.data.refreshToken).toEqual(expect.any(String));
  });

  it("401s and clears cookies without a token", async () => {
    const res = await request(app).post("/api/auth/refresh-token");
    expect(res.status).toBe(401);
    const cleared = (res.headers["set-cookie"] as unknown as string[]).join("\n");
    expect(cleared).toMatch(/hasSession=;/);
  });

  it("rejects malformed tokens", async () => {
    expect((await refresh("refreshToken=garbage")).status).toBe(401);
    expect((await refresh("refreshToken=0123456789abcdef01234567.x")).status).toBe(401);
  });

  it("tolerates a concurrent refresh with the just-rotated token (two tabs)", async () => {
    const user = await createTestUser();
    const first = await refresh(user.refreshCookie);
    expect(first.status).toBe(200);

    // A second tab sends the old token moments later
    const second = await refresh(user.refreshCookie);
    expect(second.status).toBe(200);
    expect((await me(second.body.data.accessToken)).status).toBe(200);
    // It doesn't rotate again: the browser already holds the newer cookie
    expect(getSetCookie(second, "refreshToken")).toBeUndefined();

    // And the newest token still works
    const newest = getSetCookie(first, "refreshToken")!.value;
    expect((await refresh(`refreshToken=${newest}`)).status).toBe(200);
  });

  it("detects reuse of a rotated token and revokes the whole session", async () => {
    const user = await createTestUser();
    const first = await refresh(user.refreshCookie);
    const newest = getSetCookie(first, "refreshToken")!.value;
    const accessToken = first.body.data.accessToken;

    // Replay the old token after the grace window
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + ROTATION_GRACE_MS + 1000);

    const replay = await refresh(user.refreshCookie);
    expect(replay.status).toBe(401);

    // The legitimate holder is signed out too: refresh and access token both dead
    expect((await refresh(`refreshToken=${newest}`)).status).toBe(401);
    expect((await me(accessToken)).status).toBe(401);

    const session = await Session.findById(user.refreshToken.split(".")[0]).lean();
    expect(session!.revokedReason).toBe("reuse");
  });

  it("rejects a token whose secret was never issued", async () => {
    const user = await createTestUser();
    const [sessionId] = user.refreshToken.split(".");
    const res = await refresh(`refreshToken=${sessionId}.forged-secret`);
    expect(res.status).toBe(401);
  });

  it("rejects expired sessions", async () => {
    const user = await createTestUser();
    await Session.updateOne(
      { _id: user.refreshToken.split(".")[0] },
      { expiresAt: new Date(Date.now() - 1000) },
    );
    expect((await refresh(user.refreshCookie)).status).toBe(401);
  });

  it("refuses banned users and ends their session", async () => {
    const user = await createTestUser();
    await User.updateOne({ _id: user._id }, { isBlocked: true });
    expect((await refresh(user.refreshCookie)).status).toBe(403);
    const session = await Session.findById(user.refreshToken.split(".")[0]).lean();
    expect(session!.revokedAt).toBeTruthy();
  });
});

describe("multiple sessions", () => {
  it("keeps two devices signed in at once", async () => {
    const user = await createTestUser();
    const second = await loginAgain(user);

    expect((await refresh(user.refreshCookie)).status).toBe(200);
    expect((await refresh(second.refreshCookie)).status).toBe(200);
    expect((await me(user.accessToken)).status).toBe(200);
    expect((await me(second.accessToken)).status).toBe(200);
  });

  it("logout ends only the current session, and its access token stops working", async () => {
    const user = await createTestUser();
    const second = await loginAgain(user);

    const out = await request(app).post("/api/auth/logout").set("Cookie", user.refreshCookie);
    expect(out.status).toBe(200);
    expect((out.headers["set-cookie"] as unknown as string[]).join("\n")).toMatch(/refreshToken=;/);

    expect((await me(user.accessToken)).status).toBe(401);
    expect((await refresh(user.refreshCookie)).status).toBe(401);

    expect((await me(second.accessToken)).status).toBe(200);
    expect((await refresh(second.refreshCookie)).status).toBe(200);
  });

  it("logout works with only a bearer token (expired cookie case)", async () => {
    const user = await createTestUser();
    const out = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${user.accessToken}`);
    expect(out.status).toBe(200);
    expect((await refresh(user.refreshCookie)).status).toBe(401);
  });

  it("logout with no credentials still succeeds and clears cookies", async () => {
    const out = await request(app).post("/api/auth/logout");
    expect(out.status).toBe(200);
  });

  it("logout can't be triggered with just a session id", async () => {
    const user = await createTestUser();
    const [sessionId] = user.refreshToken.split(".");
    await request(app).post("/api/auth/logout").set("Cookie", `refreshToken=${sessionId}.nope`);
    expect((await refresh(user.refreshCookie)).status).toBe(200);
  });

  it("logout-all ends every session", async () => {
    const user = await createTestUser();
    const second = await loginAgain(user);

    const res = await request(app)
      .post("/api/auth/logout-all")
      .set("Authorization", `Bearer ${user.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.sessionsEnded).toBe(2);

    expect((await me(second.accessToken)).status).toBe(401);
    expect((await refresh(second.refreshCookie)).status).toBe(401);
  });

  it("lists sessions, marks the current one, and revokes another", async () => {
    const user = await createTestUser();
    const second = await loginAgain(user, "Phone browser");

    const list = await request(app)
      .get("/api/auth/sessions")
      .set("Authorization", `Bearer ${user.accessToken}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
    const current = list.body.data.find((s: { current: boolean }) => s.current);
    const other = list.body.data.find((s: { current: boolean }) => !s.current);
    expect(current._id).toBe(user.refreshToken.split(".")[0]);
    expect(other.userAgent).toBe("Phone browser");
    // No secrets in the list
    expect(JSON.stringify(list.body.data)).not.toMatch(/tokenHash/);

    const del = await request(app)
      .delete(`/api/auth/sessions/${other._id}`)
      .set("Authorization", `Bearer ${user.accessToken}`);
    expect(del.status).toBe(200);
    expect((await me(second.accessToken)).status).toBe(401);
  });

  it("can't revoke another user's session", async () => {
    const alice = await createTestUser();
    const bob = await createTestUser();
    const res = await request(app)
      .delete(`/api/auth/sessions/${bob.refreshToken.split(".")[0]}`)
      .set("Authorization", `Bearer ${alice.accessToken}`);
    expect(res.status).toBe(404);
    expect((await me(bob.accessToken)).status).toBe(200);
  });
});

describe("POST /auth/change-password", () => {
  it("changes the password and signs out other devices only", async () => {
    const user = await createTestUser();
    const second = await loginAgain(user);

    const res = await request(app)
      .post("/api/auth/change-password")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .send({ currentPassword: user.password, newPassword: "new-password-456" });
    expect(res.status).toBe(200);
    expect(res.body.data.otherSessionsEnded).toBe(1);

    expect((await me(user.accessToken)).status).toBe(200);
    expect((await me(second.accessToken)).status).toBe(401);

    const oldLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: user.email, password: user.password });
    expect(oldLogin.status).toBe(401);
    const newLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: user.email, password: "new-password-456" });
    expect(newLogin.status).toBe(200);
  });

  it("rejects a wrong current password", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/auth/change-password")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .send({ currentPassword: "wrong", newPassword: "new-password-456" });
    expect(res.status).toBe(401);
  });

  it("validates the new password", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/auth/change-password")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .send({ currentPassword: user.password, newPassword: "123" });
    expect(res.status).toBe(422);
  });
});

describe("access tokens", () => {
  it("are rejected without a session id (pre-M2 tokens)", async () => {
    const jwt = await import("jsonwebtoken");
    const user = await createTestUser();
    const legacy = jwt.default.sign({ userId: user._id, email: user.email }, "test-access-secret", {
      expiresIn: 60,
    });
    expect((await me(legacy)).status).toBe(401);
  });

  it("are not read from cookies any more", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .get("/api/users/me")
      .set("Cookie", `accessToken=${user.accessToken}`);
    expect(res.status).toBe(401);
  });
});
