import { describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { Chat } from "../../models/chat.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import {
  authHeader,
  createDirectChat,
  createGroupChat,
  listMessages,
  requestDirectChat,
} from "../helpers/chat.ts";
import { sleep, useSocketServer } from "../helpers/sockets.ts";
import type { ChatDTO, NewMessagePayload, PrivacySettings } from "../../types/index.ts";

// Milestone 13 (S27): a first message to someone you share no chat with is a request.

useTestDb();
const { connect, waitFor, record } = useSocketServer();

const pair = (): Promise<[TestUser, TestUser]> =>
  Promise.all([createTestUser({ name: "Sender" }), createTestUser({ name: "Receiver" })]);
const post = (from: TestUser, path: string, body: object = {}) =>
  request(app).post(`/api${path}`).set(authHeader(from)).send(body);
const say = (from: TestUser, chatId: string, content = "hi", clientId?: string) =>
  post(from, `/chats/${chatId}/messages`, { content, clientId });
const chatsOf = async (user: TestUser): Promise<ChatDTO[]> =>
  (await request(app).get("/api/chats").set(authHeader(user)).expect(200)).body.data;
const decline = (user: TestUser, chatId: string) =>
  request(app).delete(`/api/chats/${chatId}/request`).set(authHeader(user));
const setPrivacy = (user: TestUser, settings: Partial<PrivacySettings>) =>
  request(app).patch("/api/users/me/privacy").set(authHeader(user)).send(settings).expect(200);

describe("a first message to a stranger", () => {
  it("appears for them with the message, not when the chat is opened", async () => {
    const [a, b] = await pair();
    const sb = await connect(b);
    const chats = record<ChatDTO>(sb, "chat:new");
    const messages = record<NewMessagePayload>(sb, "message:new");

    const chat = await requestDirectChat(a, b);
    expect(chat).toMatchObject({ request: "outgoing", requestMessagesLeft: 3 });
    await sleep(50);
    expect(chats).toEqual([]);
    expect(await chatsOf(b)).toEqual([]);

    await say(a, chat._id, "hello?").expect(201);
    await say(a, chat._id, "anyone?").expect(201);
    await sleep(50);
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({
      request: "incoming",
      unreadCount: 1,
      lastMessage: { content: "hello?" },
    });
    // Marked, so clients don't notify
    expect(messages).toEqual([expect.objectContaining({ content: "anyone?", request: true })]);
    expect((await chatsOf(b))[0]).toMatchObject({ request: "incoming", unreadCount: 2 });
    expect((await chatsOf(a))[0]).toMatchObject({ request: "outgoing", requestMessagesLeft: 1 });
  });

  it("tells the sender nothing until it's accepted", async () => {
    const [a, b] = await pair();
    const [sa, sb] = [await connect(a), await connect(b)];
    const heard: string[] = [];
    sa.onAny((event: string) => heard.push(event));
    const own = waitFor<NewMessagePayload>(sa, "message:new");

    const chat = await requestDirectChat(a, b);
    await say(a, chat._id).expect(201);
    expect((await own).deliveredTo).toEqual([]);
    await request(app).patch(`/api/chats/${chat._id}/messages/read`).set(authHeader(b)).expect(200);
    sb.emit("typing:start", { chatId: chat._id });
    sb.close();
    await sleep(200);
    await connect(b);
    await sleep(50);
    expect(heard.sort()).toEqual(["chat:new", "message:new"]);

    const [forA] = await chatsOf(a);
    const other = forA.members.find((m) => m._id === b._id)!;
    expect(other).toEqual({ _id: b._id, name: b.name, avatar: "" });
    expect(forA.readStates.find((s) => s.user === b._id)).toEqual({ user: b._id });
    // Writing to someone doesn't make you their contact
    const profile = await request(app).get(`/api/users/${b._id}`).set(authHeader(a)).expect(200);
    expect(profile.body.data).not.toHaveProperty("lastSeen");
  });

  it("stops at 3 messages, however they're sent, and a retry isn't a fourth", async () => {
    const [a, b] = await pair();
    const chat = await requestDirectChat(a, b);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => say(a, chat._id, `m${i}`, `client-id-${i}`)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 201, 403, 403, 403]);
    const sent = results.findIndex((r) => r.status === 201);
    await say(a, chat._id, `m${sent}`, `client-id-${sent}`).expect(201);
    expect(await listMessages(b, chat._id)).toHaveLength(3);

    const sa = await connect(a);
    const ack = await new Promise((resolve) =>
      sa.emit("message:send", { chatId: chat._id, content: "socket" }, resolve),
    );
    expect(ack).toMatchObject({ ok: false });
  });

  it("can't be answered before it's accepted", async () => {
    const [a, b] = await pair();
    const chat = await requestDirectChat(a, b);
    const { body } = await say(a, chat._id).expect(201);
    await say(b, chat._id).expect(403);
    await post(b, `/messages/${body.data._id}/reactions`, { emoji: "👍" }).expect(403);
  });
});

describe("accepting", () => {
  it("makes it an ordinary chat for both, with presence", async () => {
    const [a, b] = await pair();
    const chat = await requestDirectChat(a, b);
    for (let i = 0; i < 3; i++) await say(a, chat._id).expect(201);
    const [sa] = [await connect(a), await connect(b)];
    const updated = waitFor<ChatDTO>(sa, "chat:updated");
    const online = waitFor<{ userId: string }>(sa, "user:online");

    const res = await post(b, `/chats/${chat._id}/accept`).expect(200);
    expect(res.body.data).toMatchObject({ request: null, unreadCount: 3 });
    expect(await updated).toMatchObject({ _id: chat._id, request: null });
    expect((await online).userId).toBe(b._id);
    await say(a, chat._id).expect(201);
    await say(b, chat._id).expect(201);
  });

  it("is for the person it was sent to, once", async () => {
    const [a, b] = await pair();
    const stranger = await createTestUser();
    const chat = await requestDirectChat(a, b);
    await post(a, `/chats/${chat._id}/accept`).expect(404);
    await post(stranger, `/chats/${chat._id}/accept`).expect(404);
    await decline(a, chat._id).expect(404);
    await post(b, `/chats/${chat._id}/accept`).expect(200);
    await post(b, `/chats/${chat._id}/accept`).expect(404);
    await decline(b, chat._id).expect(404);
  });
});

describe("deleting", () => {
  it("hides it for good without telling the sender, whose limit stays", async () => {
    const [a, b] = await pair();
    const chat = await requestDirectChat(a, b);
    await say(a, chat._id).expect(201);
    const [sa, sb] = [await connect(a), await connect(b)];
    const heardByA: string[] = [];
    sa.onAny((event: string) => heardByA.push(event));
    const removed = waitFor<{ chatId: string }>(sb, "chat:removed");
    await decline(b, chat._id).expect(200);
    expect(await removed).toEqual({ chatId: chat._id });

    const heardByB: string[] = [];
    sb.onAny((event: string) => heardByB.push(event));
    await say(a, chat._id).expect(201);
    await say(a, chat._id).expect(201);
    await say(a, chat._id).expect(403);
    await sleep(50);
    expect(heardByB).toEqual([]);
    expect(heardByA).toEqual(["message:new", "message:new"]);
    expect(await chatsOf(b)).toEqual([]);
    expect((await chatsOf(a))[0].request).toBe("outgoing");

    // Writing to them after all is a yes
    const res = await post(b, "/chats/direct", { targetUserId: a._id }).expect(200);
    expect(res.body.data).toMatchObject({ _id: chat._id, request: null });
  });

  it("also happens when you block them", async () => {
    const [a, b] = await pair();
    const chat = await requestDirectChat(a, b);
    await say(a, chat._id).expect(201);
    await post(b, `/users/block/${a._id}`).expect(200);
    expect(await chatsOf(b)).toEqual([]);
    await say(a, chat._id).expect(403);
  });

  it("happens to the requests of a deleted account", async () => {
    const [a, b] = await pair();
    const chat = await requestDirectChat(a, b);
    await say(a, chat._id).expect(201);
    await request(app)
      .delete("/api/users/me")
      .set(authHeader(a))
      .send({ password: a.password })
      .expect(200);
    expect(await chatsOf(b)).toEqual([]);
  });
});

describe("who needs a request", () => {
  it("not people who share a group", async () => {
    const [a, b] = await pair();
    await createGroupChat(await createTestUser(), [a, b]);
    expect((await requestDirectChat(a, b)).request).toBeNull();
  });

  it("opening your own incoming request doesn't accept it", async () => {
    const [a, b] = await pair();
    const chat = await requestDirectChat(a, b);
    await say(a, chat._id).expect(201);
    expect((await requestDirectChat(b, a)).request).toBe("incoming");
  });

  it("two people opening a chat with each other are both in", async () => {
    const [a, b] = await pair();
    await requestDirectChat(a, b);
    expect((await requestDirectChat(b, a)).request).toBeNull();
  });

  it("chats from before requests existed carry on", async () => {
    const [a, b] = await pair();
    await Chat.create({ type: "direct", members: [a._id, b._id], createdBy: a._id } as never);
    expect((await createDirectChat(a, b)).request).toBeNull();
  });
});

describe("who can message me", () => {
  it.each([
    ["contacts", false, 403],
    ["contacts", true, 201],
    ["nobody", true, 403],
  ] as const)("%s, from a contact: %s → %i", async (messages, isContact, status) => {
    const [a, b] = await pair();
    if (isContact) await createGroupChat(await createTestUser(), [a, b]);
    await setPrivacy(b, { messages });
    await post(a, "/chats/direct", { targetUserId: b._id }).expect(status);
  });

  it("doesn't close chats that are already open", async () => {
    const [a, b] = await pair();
    const chat = await createDirectChat(a, b);
    await setPrivacy(b, { messages: "nobody" });
    await say(a, chat._id).expect(201);
  });
});
