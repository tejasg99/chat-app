import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "net";
import { io as ioClient, type Socket } from "socket.io-client";
import { buildServer, type AppServer } from "../../createServer.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser } from "../helpers/auth.ts";
import { createDirectChat } from "../helpers/chat.ts";
import request from "supertest";
import app from "../../app.ts";
import type { MessageDTO } from "../../types/index.ts";

useTestDb();

let server: AppServer;
let url: string;

beforeAll(async () => {
  server = await buildServer({ redisAdapter: false });
  await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
  url = `http://localhost:${(server.httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await server.close();
});

const connect = (token?: string): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = ioClient(url, {
      auth: token ? { token } : {},
      transports: ["websocket"],
      reconnection: false,
    });
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", (err) => {
      socket.close();
      reject(err);
    });
  });

describe("socket auth handshake", () => {
  it("accepts a valid access token", async () => {
    const user = await createTestUser();
    const socket = await connect(user.accessToken);
    expect(socket.connected).toBe(true);
    socket.close();
  });

  it("rejects a missing token", async () => {
    await expect(connect()).rejects.toThrow("Authentication token missing");
  });

  it("rejects an invalid token", async () => {
    await expect(connect("not-a-jwt")).rejects.toThrow("Invalid or expired token");
  });
});

// ─── Messaging ────────────────────────────────────────────────────────────────

const join = (socket: Socket, chatId: string): Promise<void> =>
  new Promise((resolve, reject) =>
    socket.emit("chat:join", chatId, (res: { ok: boolean }) =>
      res.ok ? resolve() : reject(new Error("join failed")),
    ),
  );

const next = <T>(socket: Socket, event: string): Promise<T> =>
  new Promise((resolve) => socket.once(event, resolve));

describe("socket messaging", () => {
  it("a live reply carries the replied-to message and its sender's name (B1)", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [sa, sb] = await Promise.all([connect(a.accessToken), connect(b.accessToken)]);
    await Promise.all([join(sa, chat._id), join(sb, chat._id)]);

    const first = next<MessageDTO>(sb, "message:new");
    sb.emit("message:send", { chatId: chat._id, content: "lunch?" });
    const parent = await first;

    const second = next<MessageDTO>(sb, "message:new");
    sa.emit("message:send", { chatId: chat._id, content: "yes", replyTo: parent._id });
    const reply = await second;

    expect(reply.sender).toMatchObject({ _id: a._id, name: a.name });
    expect(reply.replyTo).toMatchObject({
      _id: parent._id,
      content: "lunch?",
      sender: { _id: b._id, name: b.name },
    });
    sa.close();
    sb.close();
  });

  it("read receipts tell the room which messages the reader read (B4)", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [sa, sb] = await Promise.all([connect(a.accessToken), connect(b.accessToken)]);
    await Promise.all([join(sa, chat._id), join(sb, chat._id)]);

    const delivered = next<MessageDTO>(sb, "message:new");
    sa.emit("message:send", { chatId: chat._id, content: "hi" });
    const message = await delivered;

    const receipt = next<{ userId: string; messageIds: string[] }>(sa, "message:read");
    sb.emit("message:read", { chatId: chat._id });
    expect(await receipt).toMatchObject({ userId: b._id, messageIds: [message._id] });
    sa.close();
    sb.close();
  });

  it("deleting over REST broadcasts message:deleted to the room (B12)", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const sb = await connect(b.accessToken);
    await join(sb, chat._id);

    const created = await request(app)
      .post(`/api/chats/${chat._id}/messages`)
      .set("Authorization", `Bearer ${a.accessToken}`)
      .send({ content: "oops" });

    const deleted = next<{ messageId: string; chatId: string }>(sb, "message:deleted");
    await request(app)
      .delete(`/api/messages/${created.body.data._id}`)
      .set("Authorization", `Bearer ${a.accessToken}`)
      .expect(200);
    expect(await deleted).toEqual({ messageId: created.body.data._id, chatId: chat._id });
    sb.close();
  });

  it("a non-member cannot join a chat room", async () => {
    const [a, b, outsider] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const chat = await createDirectChat(a, b);
    const so = await connect(outsider.accessToken);
    await expect(join(so, chat._id)).rejects.toThrow("join failed");
    so.close();
  });
});
