import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { User } from "../../models/user.model.ts";
import { Session } from "../../models/session.model.ts";
import { Report } from "../../models/report.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, makeAdmin } from "../helpers/auth.ts";
import { authHeader, createDirectChat, createGroupChat, listMessages } from "../helpers/chat.ts";
import { useSocketServer } from "../helpers/sockets.ts";

// Milestone 4: public profiles (S1), blocked list, account deletion,
// moderation (bans, reports with refPath fixed, S10).

useTestDb();
const { connect, waitFor } = useSocketServer();

describe("public profiles (S1)", () => {
  it("never include email, role or block list", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const profile = () => request(app).get(`/api/users/${b._id}`).set(authHeader(a)).expect(200);
    // Someone you share no chat with is a name and a photo (S21)
    expect(Object.keys((await profile()).body.data).sort()).toEqual(["_id", "avatar", "name"]);

    await createDirectChat(a, b);
    expect(Object.keys((await profile()).body.data).sort()).toEqual(
      ["_id", "avatar", "createdAt", "isOnline", "lastSeen", "name"].sort(),
    );
  });

  it("chat member lists don't include emails", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    for (const member of chat.members) expect(member).not.toHaveProperty("email");
  });

  it("GET /users/me says whether the account has a password", async () => {
    const a = await createTestUser();
    const res = await request(app).get("/api/users/me").set(authHeader(a)).expect(200);
    expect(res.body.data).toMatchObject({ _id: a._id, email: a.email, hasPassword: true });
  });
});

describe("blocked users list", () => {
  it("lists the people you blocked", async () => {
    const [a, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    await request(app).post(`/api/users/block/${b._id}`).set(authHeader(a)).expect(200);
    await request(app).post(`/api/users/block/${c._id}`).set(authHeader(a)).expect(200);
    const res = await request(app).get("/api/users/me/blocked").set(authHeader(a)).expect(200);
    expect(res.body.data.map((u: { _id: string }) => u._id).sort()).toEqual([b._id, c._id].sort());
  });
});

describe("deleting your account", () => {
  it("needs the password", async () => {
    const a = await createTestUser();
    await request(app).delete("/api/users/me").set(authHeader(a)).send({}).expect(400);
    await request(app)
      .delete("/api/users/me")
      .set(authHeader(a))
      .send({ password: "wrong-password" })
      .expect(401);
  });

  it("anonymises the user, leaves groups, ends sessions and frees the email", async () => {
    const [a, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const group = await createGroupChat(a, [b, c]);
    const dm = await createDirectChat(a, b);
    await request(app)
      .post(`/api/chats/${dm._id}/messages`)
      .set(authHeader(a))
      .send({ content: "bye" })
      .expect(201);
    const sa = await connect(a);
    const dropped = waitFor(sa, "disconnect");

    await request(app)
      .delete("/api/users/me")
      .set(authHeader(a))
      .send({ password: a.password })
      .expect(200);
    await dropped;

    const user = await User.findById(a._id).lean();
    expect(user).toMatchObject({ name: "Deleted account", isBlocked: true });
    expect(user?.deletedAt).toBeInstanceOf(Date);
    expect(await Session.countDocuments({ user: a._id, revokedAt: null })).toBe(0);

    // Their group passed to b, with the usual notices
    const groupMessages = await listMessages(b, group._id);
    expect(groupMessages.map((m) => m.system?.event)).toEqual([
      "group_created",
      "member_left",
      "admin_assigned",
    ]);

    // Their DM history remains, from "Deleted account", and can't be answered
    const dmMessages = await listMessages(b, dm._id);
    expect(dmMessages[0].sender.name).toBe("Deleted account");
    await request(app)
      .post(`/api/chats/${dm._id}/messages`)
      .set(authHeader(b))
      .send({ content: "hello?" })
      .expect(403);

    // The old token no longer works and the email can be used again
    // The session is revoked, so the token is refused outright
    await request(app).get("/api/users/me").set(authHeader(a)).expect(401);
    await request(app)
      .post("/api/auth/signup")
      .send({ name: "Again", email: a.email, password: "password123" })
      .expect(202);
    expect(await User.countDocuments({ email: a.email })).toBe(1);
  });
});

describe("moderation", () => {
  it("only admins can list reports or ban", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await request(app).get("/api/reports").set(authHeader(a)).expect(403);
    await request(app).post(`/api/admin/users/${b._id}/ban`).set(authHeader(a)).expect(403);
  });

  it("lists reports with the reporter, reported user and message", async () => {
    const [admin, a, b] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    await makeAdmin(admin);
    const chat = await createDirectChat(a, b);
    const msg = await request(app)
      .post(`/api/chats/${chat._id}/messages`)
      .set(authHeader(b))
      .send({ content: "rude words" })
      .expect(201);

    await request(app)
      .post("/api/reports")
      .set(authHeader(a))
      .send({ targetType: "message", targetId: msg.body.data._id, reason: "harassment" })
      .expect(201);
    await request(app)
      .post("/api/reports")
      .set(authHeader(a))
      .send({ targetType: "user", targetId: b._id, reason: "spam" })
      .expect(201);

    const res = await request(app).get("/api/reports").set(authHeader(admin)).expect(200);
    const reports = res.body.data.reports;
    expect(reports).toHaveLength(2);
    const messageReport = reports.find((r: { targetType: string }) => r.targetType === "message");
    expect(messageReport).toMatchObject({
      reason: "harassment",
      reportedBy: { _id: a._id },
      user: { _id: b._id, isBanned: false },
      message: { content: "rude words" },
    });
  });

  it("the report target populates through the fixed ref (S10)", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await request(app)
      .post("/api/reports")
      .set(authHeader(a))
      .send({ targetType: "user", targetId: b._id, reason: "spam" })
      .expect(201);
    const report = await Report.findOne().populate("targetId").lean();
    expect((report?.targetId as unknown as { name: string }).name).toBe(b.name);
  });

  it("a ban ends sessions and sockets; unban lets them log in again", async () => {
    const [admin, b] = await Promise.all([createTestUser(), createTestUser()]);
    await makeAdmin(admin);
    const sb = await connect(b);
    const dropped = waitFor(sb, "disconnect");

    await request(app)
      .post(`/api/admin/users/${b._id}/ban`)
      .set(authHeader(admin))
      .send({ reason: "Spam links in every group" })
      .expect(200);
    await dropped;
    // The session is revoked, so the token is refused outright
    await request(app).get("/api/users/me").set(authHeader(b)).expect(401);
    await request(app)
      .post("/api/auth/login")
      .send({ email: b.email, password: b.password })
      .expect((res) => expect(res.status).toBeGreaterThanOrEqual(400));

    await request(app).delete(`/api/admin/users/${b._id}/ban`).set(authHeader(admin)).expect(200);
    await request(app)
      .post("/api/auth/login")
      .send({ email: b.email, password: b.password })
      .expect(200);
  });

  it("admins can't ban themselves or other admins", async () => {
    const [admin, other] = await Promise.all([createTestUser(), createTestUser()]);
    await makeAdmin(admin);
    await makeAdmin(other);
    const ban = (id: string) =>
      request(app)
        .post(`/api/admin/users/${id}/ban`)
        .set(authHeader(admin))
        .send({ reason: "Testing" });
    await ban(admin._id).expect(400);
    await ban(other._id).expect(400);
  });
});
