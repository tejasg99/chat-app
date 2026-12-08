import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat } from "../helpers/chat.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import type { ChatDTO, SendMessageAck } from "../../types/index.ts";

// Milestone 4 (S4): blocking works in both directions.

useTestDb();
const { connect, waitFor } = useSocketServer();

const block = (by: TestUser, target: TestUser) =>
  request(app).post(`/api/users/block/${target._id}`).set(authHeader(by));
const unblock = (by: TestUser, target: TestUser) =>
  request(app).delete(`/api/users/block/${target._id}`).set(authHeader(by));
const sendRest = (from: TestUser, chatId: string, content = "hi") =>
  request(app).post(`/api/chats/${chatId}/messages`).set(authHeader(from)).send({ content });

describe("direct chats", () => {
  it("neither side can start a new DM after a block", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await block(a, b).expect(200);

    await request(app)
      .post("/api/chats/direct")
      .set(authHeader(a))
      .send({ targetUserId: b._id })
      .expect(403);
    await request(app)
      .post("/api/chats/direct")
      .set(authHeader(b))
      .send({ targetUserId: a._id })
      .expect(403);
  });

  it("an existing DM stays readable but neither side can send", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    await sendRest(a, chat._id).expect(201);

    await block(b, a).expect(200);

    await sendRest(a, chat._id).expect(403);
    await sendRest(b, chat._id).expect(403);
    await request(app).get(`/api/chats/${chat._id}/messages`).set(authHeader(a)).expect(200);

    // Fetching the existing chat still works for both
    await request(app)
      .post("/api/chats/direct")
      .set(authHeader(a))
      .send({ targetUserId: b._id })
      .expect(200);

    // Socket sends are refused with a reason
    const sa = await connect(a);
    const ack = await new Promise<SendMessageAck>((resolve) =>
      sa.emit("message:send", { chatId: chat._id, content: "still?" }, resolve),
    );
    expect(ack).toMatchObject({ ok: false });

    await unblock(b, a).expect(200);
    await sendRest(a, chat._id).expect(201);
  });

  it("tells the blocked person (blockedByOther) and the blocker's other tabs", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [sa, sb] = await Promise.all([connect(a), connect(b)]);

    const blocks = waitFor<{ blockedUsers: string[] }>(sa, "user:blocks");
    const forB = waitFor<ChatDTO>(sb, "chat:updated");
    await block(a, b).expect(200);

    expect((await blocks).blockedUsers).toEqual([b._id]);
    expect(await forB).toMatchObject({ _id: chat._id, blockedByOther: true });

    const list = await request(app).get("/api/chats").set(authHeader(b)).expect(200);
    expect(list.body.data[0].blockedByOther).toBe(true);
    const own = await request(app).get("/api/chats").set(authHeader(a)).expect(200);
    expect(own.body.data[0].blockedByOther).toBe(false);
  });
});

describe("search", () => {
  it("hides people in both directions", async () => {
    const [a, b] = await Promise.all([
      createTestUser({ name: "Searcher Alpha" }),
      createTestUser({ name: "Hidden Bravo" }),
    ]);
    const search = (who: TestUser, q: string) =>
      request(app).get("/api/users/search").query({ q }).set(authHeader(who));

    expect((await search(a, "Bravo")).body.data).toHaveLength(1);

    await block(b, a).expect(200);
    expect((await search(a, "Bravo")).body.data).toHaveLength(0);
    expect((await search(b, "Alpha")).body.data).toHaveLength(0);
  });

  it("shows an email only when it is exactly what was searched for", async () => {
    const [a, b] = await Promise.all([
      createTestUser(),
      createTestUser({ name: "Charlie Email", email: "charlie.email@example.com" }),
    ]);
    const byName = await request(app)
      .get("/api/users/search")
      .query({ q: "Charlie" })
      .set(authHeader(a));
    expect(byName.body.data[0].email).toBeUndefined();

    const byEmail = await request(app)
      .get("/api/users/search")
      .query({ q: "charlie.email@example.com" })
      .set(authHeader(a));
    expect(byEmail.body.data[0]).toMatchObject({ _id: b._id, email: "charlie.email@example.com" });
  });
});
