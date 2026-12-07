import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { createDirectChat } from "../helpers/chat.ts";
import { deleteMessageService, markAsReadService } from "../../services/message.service.ts";

useTestDb();

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.accessToken}` });

const send = async (u: TestUser, chatId: string, body: Record<string, unknown>) => {
  const res = await request(app).post(`/api/chats/${chatId}/messages`).set(auth(u)).send(body);
  expect(res.status).toBe(201);
  return res.body.data;
};

describe("auth responses use _id (B15)", () => {
  it("signup and login return the user with _id and no id or secrets", async () => {
    const signup = await request(app)
      .post("/api/auth/signup")
      .send({ name: "Shape", email: "shape@example.com", password: "password123" });
    expect(signup.status).toBe(201);
    expect(signup.body.data.user._id).toEqual(expect.any(String));
    expect(signup.body.data.user).not.toHaveProperty("id");
    expect(signup.body.data.user).not.toHaveProperty("password");

    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: "shape@example.com", password: "password123" });
    expect(login.body.data.user._id).toBe(signup.body.data.user._id);
    expect(login.body.data.user).not.toHaveProperty("password");
    expect(login.body.data.user.email).toBe("shape@example.com");
  });

  it("GET /users/:id does not leak block lists, role or Google id", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const res = await request(app).get(`/api/users/${b._id}`).set(auth(a));
    expect(res.status).toBe(200);
    expect(res.body.data._id).toBe(b._id);
    for (const key of ["blockedUsers", "role", "googleId", "isBlocked", "refreshToken"]) {
      expect(res.body.data).not.toHaveProperty(key);
    }
  });
});

describe("chat responses", () => {
  it("serialize members as public users", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    expect(chat.members.map((m) => m._id).sort()).toEqual([a._id, b._id].sort());
    expect(chat.members[0]).not.toHaveProperty("email");
    expect(chat.lastMessage).toBeNull();
  });

  it("adding members with a `members` array returns the populated chat", async () => {
    const [a, b, c, d] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const group = await request(app)
      .post("/api/chats/group")
      .set(auth(a))
      .send({ name: "Team", members: [b._id, c._id] });
    expect(group.status).toBe(201);

    const res = await request(app)
      .post(`/api/chats/${group.body.data._id}/members`)
      .set(auth(a))
      .send({ members: [d._id] });
    expect(res.status).toBe(200);
    expect(res.body.data.members.map((m: { name: string }) => m.name)).toContain(d.name);
  });

  it("include the last message with its reply populated", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const parent = await send(b, chat._id, { content: "lunch?" });
    await send(a, chat._id, { content: "yes", replyTo: parent._id });

    const res = await request(app).get("/api/chats").set(auth(a));
    expect(res.body.data[0].lastMessage).toMatchObject({
      content: "yes",
      sender: { name: a.name },
      replyTo: { content: "lunch?", sender: { name: b.name } },
    });
  });
});

describe("messages", () => {
  it("rejects a malformed reply target with 400, not 500", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const res = await request(app)
      .post(`/api/chats/${chat._id}/messages`)
      .set(auth(a))
      .send({ content: "hi", replyTo: "not-an-id" });
    expect(res.status).toBe(400);
  });

  it("DELETE keeps a tombstone in history with the content cleared (B12)", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const parent = await send(a, chat._id, { content: "secret" });
    await send(b, chat._id, { content: "what?", replyTo: parent._id });

    const del = await request(app).delete(`/api/messages/${parent._id}`).set(auth(a));
    expect(del.status).toBe(200);
    expect(del.body.data).toMatchObject({ _id: parent._id, isDeleted: true, content: "" });

    const history = await request(app).get(`/api/chats/${chat._id}/messages`).set(auth(b));
    const [reply, tombstone] = history.body.data.messages;
    expect(tombstone).toMatchObject({ _id: parent._id, isDeleted: true, content: "" });
    expect(reply.replyTo).toMatchObject({ isDeleted: true, content: "" });
    expect(history.body.data.total).toBe(2);
  });

  it("only the sender can delete, and only once", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const m = await send(a, chat._id, { content: "hi" });

    await expect(deleteMessageService(m._id, b._id)).rejects.toMatchObject({ statusCode: 403 });
    await deleteMessageService(m._id, a._id);
    await expect(deleteMessageService(m._id, a._id)).rejects.toMatchObject({ statusCode: 400 });
    await expect(deleteMessageService("nope", a._id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("mark-as-read moves the read mark to the newest message and rejects non-members", async () => {
    const [a, b, outsider] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const chat = await createDirectChat(a, b);
    const m = await send(a, chat._id, { content: "hi" });

    const res = await request(app).patch(`/api/chats/${chat._id}/messages/read`).set(auth(b));
    expect(res.status).toBe(200);
    expect(res.body.data.lastReadAt).toBe(m.createdAt);

    await expect(markAsReadService(chat._id, outsider._id)).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});
