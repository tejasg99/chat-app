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
    await expect(connect("not-a-jwt")).rejects.toThrow("Invalid token");
  });
});

// ─── Messaging ────────────────────────────────────────────────────────────────

const next = <T>(socket: Socket, event: string): Promise<T> =>
  new Promise((resolve) => socket.once(event, resolve));

describe("socket messaging", () => {
  it("a live reply carries the replied-to message and its sender's name (B1)", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [sa, sb] = await Promise.all([connect(a.accessToken), connect(b.accessToken)]);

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

  it("read receipts tell the room how far the reader has read", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [sa, sb] = await Promise.all([connect(a.accessToken), connect(b.accessToken)]);

    const delivered = next<MessageDTO>(sb, "message:new");
    sa.emit("message:send", { chatId: chat._id, content: "hi" });
    const message = await delivered;

    const receipt = next<{ chatId: string; userId: string; at: string }>(sa, "chat:read");
    sb.emit("message:read", { chatId: chat._id });
    expect(await receipt).toEqual({ chatId: chat._id, userId: b._id, at: message.createdAt });
    sa.close();
    sb.close();
  });

  it("deleting over REST broadcasts message:deleted to the room (B12)", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const sb = await connect(b.accessToken);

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

  it("a non-member gets nothing from a chat and can't type into it", async () => {
    const [a, b, outsider] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const chat = await createDirectChat(a, b);
    const [sa, sb, so] = await Promise.all([
      connect(a.accessToken),
      connect(b.accessToken),
      connect(outsider.accessToken),
    ]);
    const leaked: string[] = [];
    so.onAny((event) => leaked.push(event));
    sb.onAny((event) => leaked.push(`b:${event}`));

    so.emit("typing:start", { chatId: chat._id });
    const ack = await new Promise<{ ok: boolean }>((resolve) =>
      so.emit("message:send", { chatId: chat._id, content: "let me in" }, resolve),
    );
    expect(ack.ok).toBe(false);

    const delivered = next<MessageDTO>(sb, "message:new");
    sa.emit("message:send", { chatId: chat._id, content: "private" });
    await delivered;
    expect(leaked.filter((e) => !e.startsWith("b:"))).not.toContain("message:new");
    expect(leaked).not.toContain("b:typing:start");
    [sa, sb, so].forEach((s) => s.close());
  });
});
