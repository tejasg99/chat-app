import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { AddressInfo } from "net";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import app from "../../app.ts";
import { buildServer, type AppServer } from "../../createServer.ts";
import { Message } from "../../models/message.model.ts";
import { redisClient } from "../../config/redis.ts";
import { presenceKey } from "../../services/presence.service.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { allowGroupAdds, createDirectChat } from "../helpers/chat.ts";
import type {
  ChatDTO,
  NewMessagePayload,
  ReceiptPayload,
  SendMessageAck,
} from "../../types/index.ts";

// Milestone 3: rooms per user and per chat, chat lifecycle events, unread
// counts, receipts, idempotent sends and presence across several sockets.

useTestDb();

let server: AppServer;
let url: string;
const open: Socket[] = [];

beforeAll(async () => {
  server = await buildServer({ redisAdapter: false });
  await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
  url = `http://localhost:${(server.httpServer.address() as AddressInfo).port}`;
});

afterEach(() => {
  open.splice(0).forEach((s) => s.close());
});

afterAll(async () => {
  await server.close();
});

/** Connects and resolves once the server has sent the presence snapshot (setup done). */
const connect = (user: TestUser): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = ioClient(url, {
      auth: { token: user.accessToken },
      transports: ["websocket"],
      reconnection: false,
    });
    open.push(socket);
    socket.once("presence:snapshot", () => resolve(socket));
    socket.on("connect_error", reject);
  });

const waitFor = <T>(socket: Socket, event: string, ms = 3000): Promise<T> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
    socket.once(event, (arg: T) => {
      clearTimeout(t);
      resolve(arg);
    });
  });

/** Collects every `event` the socket receives from now on. */
const record = <T>(socket: Socket, event: string): T[] => {
  const seen: T[] = [];
  socket.on(event, (arg: T) => seen.push(arg));
  return seen;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const send = (socket: Socket, data: Record<string, unknown>): Promise<SendMessageAck> =>
  new Promise((resolve) => socket.emit("message:send", data, resolve));

const auth = (user: TestUser) => ({ Authorization: `Bearer ${user.accessToken}` });

const createGroup = async (owner: TestUser, members: TestUser[]): Promise<ChatDTO> => {
  await allowGroupAdds(...members);
  const res = await request(app)
    .post("/api/chats/group")
    .set(auth(owner))
    .send({ name: "Team", members: members.map((m) => m._id) });
  expect(res.status).toBe(201);
  return res.body.data;
};

const listChats = async (user: TestUser): Promise<ChatDTO[]> => {
  const res = await request(app).get("/api/chats").set(auth(user)).expect(200);
  return res.body.data;
};

// ─── Rooms ────────────────────────────────────────────────────────────────────

describe("rooms joined on connect (B9)", () => {
  it("delivers messages for every chat, not just an opened one", async () => {
    const [a, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const [ab, ac] = [await createDirectChat(a, b), await createDirectChat(a, c)];
    const [sa, sb, sc] = await Promise.all([connect(a), connect(b), connect(c)]);

    const toA = record<NewMessagePayload>(sa, "message:new");
    const fromB = waitFor<NewMessagePayload>(sa, "message:new");
    sb.emit("message:send", { chatId: ab._id, content: "from b" });
    await fromB;
    const fromC = waitFor<NewMessagePayload>(sa, "message:new");
    sc.emit("message:send", { chatId: ac._id, content: "from c" });
    await fromC;

    expect(toA.map((m) => m.chat)).toEqual([ab._id, ac._id]);
  });

  it("reaches all of a user's tabs", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [tab1, tab2, sb] = await Promise.all([connect(a), connect(a), connect(b)]);

    const got = Promise.all([
      waitFor<NewMessagePayload>(tab1, "message:new"),
      waitFor<NewMessagePayload>(tab2, "message:new"),
    ]);
    sb.emit("message:send", { chatId: chat._id, content: "hi" });
    const [m1, m2] = await got;
    expect(m1._id).toBe(m2._id);
  });
});

// ─── Chat lifecycle ───────────────────────────────────────────────────────────

describe("chat lifecycle events (B10)", () => {
  it("a new DM appears for the other person, who then receives its messages", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const [sa, sb] = await Promise.all([connect(a), connect(b)]);

    // Between strangers it appears with the first message (test/integration/requests.test.ts)
    const joined = waitFor<ChatDTO>(sb, "chat:new");
    await createGroup(a, [b, await createTestUser()]);
    await joined;
    const announced = waitFor<ChatDTO>(sb, "chat:new");
    const chat = await createDirectChat(a, b);
    expect(await announced).toMatchObject({ _id: chat._id, unreadCount: 0, request: null });

    const delivered = waitFor<NewMessagePayload>(sb, "message:new");
    sa.emit("message:send", { chatId: chat._id, content: "hello" });
    expect((await delivered).content).toBe("hello");
  });

  it("opening an existing DM again announces nothing", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await createDirectChat(a, b);
    const sb = await connect(b);
    const announced = record<ChatDTO>(sb, "chat:new");

    await createDirectChat(a, b);
    await sleep(100);
    expect(announced).toEqual([]);
  });

  it("group create, add and remove keep every member's rooms in sync (B14)", async () => {
    const [owner, m1, m2, late] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const [so, s1, s2, sl] = await Promise.all([
      connect(owner),
      connect(m1),
      connect(m2),
      connect(late),
    ]);

    // Create: everyone gets chat:new and is subscribed
    const created = Promise.all([
      waitFor<ChatDTO>(s1, "chat:new"),
      waitFor<ChatDTO>(s2, "chat:new"),
    ]);
    const group = await createGroup(owner, [m1, m2]);
    expect((await created).map((c) => c._id)).toEqual([group._id, group._id]);

    // Add: the newcomer gets the chat, the others get the new member list
    await allowGroupAdds(late);
    const added = waitFor<ChatDTO>(sl, "chat:new");
    const updated = waitFor<ChatDTO>(s1, "chat:updated");
    await request(app)
      .post(`/api/chats/${group._id}/members`)
      .set(auth(owner))
      .send({ members: [late._id] })
      .expect(200);
    expect((await added).members.map((m) => m._id)).toContain(late._id);
    expect((await updated).members).toHaveLength(4);

    const toLate = waitFor<NewMessagePayload>(sl, "message:new");
    so.emit("message:send", { chatId: group._id, content: "welcome" });
    expect((await toLate).content).toBe("welcome");

    // Remove: the removed member is told and stops receiving
    const removed = waitFor<{ chatId: string }>(s2, "chat:removed");
    const shrunk = waitFor<ChatDTO>(s1, "chat:updated");
    await request(app)
      .delete(`/api/chats/${group._id}/members/${m2._id}`)
      .set(auth(owner))
      .expect(200);
    expect(await removed).toEqual({ chatId: group._id });
    expect((await shrunk).members.map((m) => m._id)).not.toContain(m2._id);

    const leaked = record<NewMessagePayload>(s2, "message:new");
    const toM1 = waitFor<NewMessagePayload>(s1, "message:new");
    so.emit("message:send", { chatId: group._id, content: "after removal" });
    await toM1;
    await sleep(50);
    expect(leaked).toEqual([]);

    // ...and can't sneak typing or reads into it either
    const typing = record(s1, "typing:start");
    s2.emit("typing:start", { chatId: group._id });
    await sleep(50);
    expect(typing).toEqual([]);
  });
});

// ─── Unread counts and receipts ───────────────────────────────────────────────

describe("unread counts", () => {
  it("are counted on the server and reset by reading", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [sa, sb] = await Promise.all([connect(a), connect(b)]);

    for (const content of ["one", "two", "three"]) {
      expect((await send(sa, { chatId: chat._id, content })).ok).toBe(true);
    }
    expect((await listChats(b))[0].unreadCount).toBe(3);
    expect((await listChats(a))[0].unreadCount).toBe(0); // your own messages never count

    // Reading reaches the other member (receipt) and the reader's own tabs
    const otherTab = await connect(b);
    const receipts = Promise.all([
      waitFor<ReceiptPayload>(sa, "chat:read"),
      waitFor<ReceiptPayload>(otherTab, "chat:read"),
    ]);
    sb.emit("message:read", { chatId: chat._id });
    const [toSender, toOwnTab] = await receipts;
    expect(toSender).toEqual(toOwnTab);
    expect(toSender.userId).toBe(b._id);

    expect((await listChats(b))[0].unreadCount).toBe(0);
    const [state] = (await listChats(a))[0].readStates.filter((r) => r.user === b._id);
    expect(state.lastReadAt).toBe(toSender.at);
  });

  it("replying counts as having read the chat", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [sa, sb] = await Promise.all([connect(a), connect(b)]);

    await send(sa, { chatId: chat._id, content: "ping" });
    await send(sb, { chatId: chat._id, content: "pong" });
    expect((await listChats(b))[0].unreadCount).toBe(0);
    expect((await listChats(a))[0].unreadCount).toBe(1);
  });

  it("new group members don't inherit the history as unread", async () => {
    const [owner, m1, m2, late] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const group = await createGroup(owner, [m1, m2]);
    const so = await connect(owner);
    await send(so, { chatId: group._id, content: "before you joined" });
    await allowGroupAdds(late);

    await request(app)
      .post(`/api/chats/${group._id}/members`)
      .set(auth(owner))
      .send({ members: [late._id] })
      .expect(200);
    expect((await listChats(late))[0].unreadCount).toBe(0);
    expect((await listChats(m1))[0].unreadCount).toBe(1);
  });
});

describe("delivery receipts", () => {
  it("marks a message delivered to recipients who are online when it's sent", async () => {
    const [a, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const group = await createGroup(a, [b, c]);
    const [sa, sb] = await Promise.all([connect(a), connect(b)]); // c is offline

    const [own, live] = [sa, sb].map((s) => waitFor<NewMessagePayload>(s, "message:new"));
    await send(sa, { chatId: group._id, content: "hi" });
    expect((await own).deliveredTo).toEqual([b._id]);
    // It's the sender's to know
    expect((await live).deliveredTo).toEqual([]);
  });

  it("marks everything delivered when a recipient comes online", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const sa = await connect(a);
    const ack = await send(sa, { chatId: chat._id, content: "while you were away" });

    const delivered = waitFor<ReceiptPayload>(sa, "chat:delivered");
    await connect(b);
    const receipt = await delivered;
    expect(receipt).toMatchObject({ chatId: chat._id, userId: b._id });
    expect(ack.ok && receipt.at >= ack.message.createdAt).toBe(true);
  });
});

// ─── Reliable send ────────────────────────────────────────────────────────────

describe("acknowledged, idempotent sends", () => {
  it("acks with the saved message and its clientId", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const sa = await connect(a);

    const ack = await send(sa, { chatId: chat._id, content: "hi", clientId: "c_1234567890" });
    expect(ack).toMatchObject({ ok: true, message: { content: "hi", clientId: "c_1234567890" } });
  });

  it("a retried send returns the original and isn't broadcast twice", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [sa, sb] = await Promise.all([connect(a), connect(b)]);
    const received = record<NewMessagePayload>(sb, "message:new");

    const payload = { chatId: chat._id, content: "once", clientId: "retry_abcdef01" };
    const [first, second] = await Promise.all([send(sa, payload), send(sa, payload)]);
    const third = await send(sa, payload);

    expect(first.ok && second.ok && third.ok).toBe(true);
    const ids = [first, second, third].map((r) => (r.ok ? r.message._id : null));
    expect(new Set(ids).size).toBe(1);
    expect(await Message.countDocuments({ chat: chat._id })).toBe(1);
    await sleep(50);
    expect(received).toHaveLength(1);
  });

  it("acks failures instead of dropping them", async () => {
    const [a, b, outsider] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const chat = await createDirectChat(a, b);
    const so = await connect(outsider);

    expect(await send(so, { chatId: chat._id, content: "hi" })).toEqual({
      ok: false,
      error: "You are not a member of this chat",
    });
    const sa = await connect(a);
    expect((await send(sa, { chatId: chat._id, content: "   " })).ok).toBe(false);
  });
});

// ─── Presence ─────────────────────────────────────────────────────────────────

describe("presence (B11)", () => {
  it("stays online while any tab is open and only tells contacts", async () => {
    const [a, b, stranger] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    await createDirectChat(a, b);
    const [sb, ss] = await Promise.all([connect(b), connect(stranger)]);
    const toStranger = [...record(ss, "user:online"), ...record(ss, "user:offline")];
    const offline = record<{ userId: string }>(sb, "user:offline");

    const online = waitFor<{ userId: string }>(sb, "user:online");
    const tab1 = await connect(a);
    expect(await online).toEqual({ userId: a._id });
    const tab2 = await connect(a);

    // Closing one tab: still online, even after the grace period
    tab1.close();
    await sleep(250);
    expect(offline).toEqual([]);

    // Closing the last tab: offline once the grace period passes
    const wentOffline = waitFor<{ userId: string; lastSeen: string }>(sb, "user:offline");
    tab2.close();
    expect((await wentOffline).userId).toBe(a._id);
    expect(toStranger).toEqual([]);
  });

  it("a quick reconnect (page reload) never shows offline", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await createDirectChat(a, b);
    const sb = await connect(b);
    const tab = await connect(a);
    const events = [...record(sb, "user:offline"), ...record(sb, "user:online")];

    tab.close();
    await sleep(20);
    await connect(a);
    await sleep(250);
    expect(events).toEqual([]);
  });

  it("sends a snapshot of online contacts on connect", async () => {
    const [a, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    await createDirectChat(a, b);
    await Promise.all([connect(b), connect(c)]); // c is online but not a contact

    const socket = ioClient(url, { auth: { token: a.accessToken }, transports: ["websocket"] });
    open.push(socket);
    const snapshot = await waitFor<{ online: string[] }>(socket, "presence:snapshot");
    expect(snapshot.online).toEqual([b._id]);
  });

  it("sockets left behind by a dead node don't keep a user online forever", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await createDirectChat(a, b);
    // A socket on a node that crashed: its disconnect never ran, its entry
    // stopped being refreshed and expires shortly
    await redisClient.zadd(presenceKey(a._id), Date.now() + 400, "dead-node-socket");

    const sb = await connect(b);
    const tab = await connect(a);
    const offline = waitFor<{ userId: string }>(sb, "user:offline", 3000);
    tab.close();
    expect((await offline).userId).toBe(a._id);
  });

  it("already-expired entries are ignored entirely", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await createDirectChat(a, b);
    await redisClient.zadd(presenceKey(a._id), Date.now() - 1000, "long-gone");

    const sb = await connect(b);
    const online = waitFor<{ userId: string }>(sb, "user:online");
    await connect(a); // counts as the first live socket
    expect(await online).toEqual({ userId: a._id });
  });
});
