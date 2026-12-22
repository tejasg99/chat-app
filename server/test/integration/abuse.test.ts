import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { redisClient } from "../../config/redis.ts";
import { RATE_LIMITED, UPLOAD_QUOTA_REACHED } from "../../middlewares/userLimit.middleware.ts";
import { Message } from "../../models/message.model.ts";
import { spendFor, USER_LIMITS, type LimitedAction } from "../../services/rateLimit.service.ts";
import { UPLOAD_QUOTA, uploadQuotaKey } from "../../services/uploadQuota.service.ts";
import { uploadPhotoService } from "../../services/upload.service.ts";
import { UNEXPECTED_ERROR } from "../../sockets/guard.ts";
import { useTestDb } from "../helpers/db.ts";
import { makePng } from "../helpers/images.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import { createTestUser, makeAdmin, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat, createGroupChat } from "../helpers/chat.ts";
import type { MessageAck } from "../../types/index.ts";

// Milestone 12: REST and sockets share one budget (S19), new buckets, the daily
// upload quota, and errors that say nothing about the inside (S30).

vi.mock("../../config/env.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/env.ts")>();
  return { ...actual, features: { ...actual.features, uploads: true } };
});
vi.mock("../../services/upload.service.ts", () => {
  const stored = async () => ({
    url: "https://res.cloudinary.com/demo/image/upload/v1/chat-app/messages/p.png",
    publicId: "chat-app/messages/p",
    width: 10,
    height: 10,
  });
  return {
    discardImage: vi.fn(async () => {}),
    uploadAvatarService: vi.fn(stored),
    uploadImageService: vi.fn(stored),
    uploadPhotoService: vi.fn(stored),
    discardPhoto: vi.fn(async () => {}),
  };
});

useTestDb();
const { connect, waitFor } = useSocketServer();

afterEach(() => vi.restoreAllMocks());

const png = makePng();

/** Uses up the user's whole budget for an action, and stops the clock so none comes back. */
const drain = async (user: TestUser, action: LimitedAction) => {
  vi.spyOn(Date, "now").mockReturnValue(Date.now());
  while ((await spendFor(action, user._id)) === 0);
};

const emitWithAck = (
  socket: Awaited<ReturnType<typeof connect>>,
  event: string,
  payload: unknown,
): Promise<MessageAck> => socket.timeout(10_000).emitWithAck(event, payload);

let me: TestUser;
let other: TestUser;
let third: TestUser;
let ids: Record<string, string>;

beforeEach(async () => {
  [me, other, third] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
  const direct = await createDirectChat(me, other);
  const group = await createGroupChat(me, [other, third]);
  const message = await request(app)
    .post(`/api/chats/${direct._id}/messages`)
    .set(authHeader(me))
    .send({ content: "hello" })
    .expect(201);
  ids = {
    ":direct": direct._id,
    ":group": group._id,
    ":message": message.body.data._id,
    ":other": other._id,
    ":third": third._id,
  };
});

const fill = (text: string) => text.replace(/:(direct|group|message|other|third)/g, (k) => ids[k]);

type Method = "get" | "post" | "patch" | "put" | "delete";
const call = (method: Method, path: string, body?: object) =>
  request(app)
    [method](`/api${fill(path)}`)
    .set(authHeader(me))
    .send(body && JSON.parse(fill(JSON.stringify(body))));

describe("every REST write has a budget (S19)", () => {
  const routes: [LimitedAction, Method, string, object?][] = [
    ["message:send", "post", "/chats/:direct/messages", { content: "hi" }],
    ["message:edit", "patch", "/messages/:message", { content: "edited" }],
    ["message:delete", "delete", "/messages/:message"],
    ["message:react", "post", "/messages/:message/reactions", { emoji: "👍" }],
    ["message:read", "patch", "/chats/:direct/messages/read"],
    ["chat:direct", "post", "/chats/direct", { targetUserId: ":third" }],
    ["chat:group", "post", "/chats/group", { name: "Team", members: [":other", ":third"] }],
    ["chat:invite", "post", "/chats/group", { name: "Team", members: [":other", ":third"] }],
    ["chat:invite", "post", "/chats/:group/members", { members: [":other"] }],
    ["chat:manage", "patch", "/chats/:group", { name: "Renamed" }],
    ["chat:manage", "put", "/chats/:group/admins/:other"],
    ["chat:manage", "delete", "/chats/:group/admins/:other"],
    ["chat:manage", "delete", "/chats/:group/members/:other"],
    ["user:block", "post", "/users/block/:third"],
    ["user:block", "delete", "/users/block/:third"],
    ["user:search", "get", "/users/search?q=test"],
    [
      "report:create",
      "post",
      "/reports",
      { targetType: "user", targetId: ":third", reason: "spam" },
    ],
  ];

  it.each(routes)("%s: %s %s is refused once it's spent", async (action, method, path, body) => {
    await drain(me, action);
    const res = await call(method, path, body);
    expect(res.status, JSON.stringify(res.body)).toBe(429);
    expect(res.body.message).toBe(RATE_LIMITED);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("counts invited people, not requests", async () => {
    const { capacity } = USER_LIMITS["chat:invite"];
    // The group in beforeEach spent 2 already
    expect(await spendFor("chat:invite", me._id, capacity - 3)).toBe(0);
    await call("post", "/chats/group", { name: "Two", members: [":other", ":third"] }).expect(429);
  });

  it("opening a chat you already have is free", async () => {
    await drain(me, "chat:direct");
    await call("post", "/chats/direct", { targetUserId: ":other" }).expect(200);
  });
});

describe("REST and sockets spend one budget (S19)", () => {
  it("messages sent over REST leave none for the socket, and the other way round", async () => {
    const socket = await connect(me);
    // Over REST until refused: at most the burst plus what refills while sending
    const { capacity } = USER_LIMITS["message:send"];
    let refused = false;
    for (let i = 0; i < capacity * 3 && !refused; i++) {
      const res = await call("post", "/chats/:direct/messages", { content: `m${i}` });
      refused = res.status === 429;
    }
    expect(refused).toBe(true);

    await drain(me, "message:send");
    const ack = await emitWithAck(socket, "message:send", { chatId: ids[":direct"], content: "x" });
    expect(ack).toEqual({ ok: false, error: RATE_LIMITED });
    await call("post", "/chats/:direct/messages", { content: "x" }).expect(429);
  });

  it("a photo counts as a message", async () => {
    await drain(me, "message:send");
    const res = await request(app)
      .post(`/api/chats/${ids[":direct"]}/messages/image`)
      .set(authHeader(me))
      .attach("image", png, { filename: "p.png", contentType: "image/png" });
    expect(res.status).toBe(429);
    expect(uploadPhotoService).not.toHaveBeenCalled();
  });
});

describe("uploads (S19)", () => {
  const routes: [string, Method, string, string][] = [
    ["photo", "post", "/chats/:direct/messages/image", "image"],
    ["group photo", "patch", "/chats/:group/avatar", "image"],
    ["avatar", "post", "/users/me/avatar", "avatar"],
  ];
  const upload = ([, method, path, field]: (typeof routes)[number]) =>
    call(method, path).attach(field, png, { filename: "p.png", contentType: "image/png" });

  it.each(routes)("%s: refused once the bucket is empty", async (...route) => {
    await drain(me, "upload:image");
    const res = await upload(route);
    expect([res.status, res.body.message]).toEqual([429, RATE_LIMITED]);
  });

  it.each(routes)("%s: counted by number and size for the day", async (...route) => {
    expect((await upload(route)).status).toBeLessThan(300);
    expect(await redisClient.hgetall(uploadQuotaKey(me._id))).toEqual({
      count: "1",
      bytes: String(png.length),
    });
    expect(await redisClient.ttl(uploadQuotaKey(me._id))).toBeGreaterThan(0);
  });

  it.each([
    ["the day's number is reached", { count: UPLOAD_QUOTA.count, bytes: 1 }],
    ["the day's size is reached", { count: 1, bytes: UPLOAD_QUOTA.bytes }],
    ["this file would go over the size", { count: 1, bytes: UPLOAD_QUOTA.bytes - 1 }],
  ])("refused, and nothing stored, when %s", async (_label, used) => {
    vi.mocked(uploadPhotoService).mockClear();
    await redisClient.hset(uploadQuotaKey(me._id), used);
    const res = await upload(routes[0]);
    expect([res.status, res.body.message]).toEqual([429, UPLOAD_QUOTA_REACHED]);
    expect(uploadPhotoService).not.toHaveBeenCalled();
  });

  it("a bad reply target is refused before the photo is stored", async () => {
    vi.mocked(uploadPhotoService).mockClear();
    const res = await upload(routes[0]).field("replyTo", "nope");
    expect(res.status).toBe(422);
    expect(uploadPhotoService).not.toHaveBeenCalled();
  });
});

describe("while Redis is down", () => {
  it("the same limits hold in this process", async () => {
    vi.spyOn(redisClient, "eval").mockRejectedValue(new Error("connection lost"));
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const { capacity } = USER_LIMITS["report:create"];
    const waits = [];
    for (let i = 0; i < capacity + 2; i++) waits.push(await spendFor("report:create", me._id));
    expect(waits.filter((w) => w === 0)).toHaveLength(capacity);
    expect(waits.at(-1)).toBeGreaterThan(0);
    // Someone else has their own budget
    expect(await spendFor("report:create", other._id)).toBe(0);
  });
});

describe("malformed ids (S30)", () => {
  // 12 characters: Mongoose's own check takes these for ids
  const bad = ["nope", "twelve-chars", "0123456789abcdef0123456g"];

  it.each<[Method, string, object?]>([
    ["get", "/chats/BAD"],
    ["get", "/chats/BAD/messages"],
    ["post", "/chats/BAD/messages", { content: "x" }],
    ["post", "/chats/BAD/messages/image"],
    ["patch", "/chats/BAD/messages/read"],
    ["patch", "/chats/BAD", { name: "Name" }],
    ["patch", "/chats/BAD/avatar"],
    ["post", "/chats/BAD/members", { members: [":third"] }],
    ["delete", "/chats/:group/members/BAD"],
    ["put", "/chats/:group/admins/BAD"],
    ["delete", "/chats/:group/admins/BAD"],
    ["delete", "/messages/BAD"],
    ["patch", "/messages/BAD", { content: "x" }],
    ["post", "/messages/BAD/reactions", { emoji: "👍" }],
    ["get", "/users/BAD"],
    ["post", "/users/block/BAD"],
    ["delete", "/users/block/BAD"],
    ["delete", "/auth/sessions/BAD"],
  ])("%s %s is a 404", async (method, path, body) => {
    for (const id of bad) {
      expect((await call(method, path.replace("BAD", id), body)).status, id).toBe(404);
    }
  });

  it.each<[Method, string, object?]>([
    ["get", "/chats/:direct/messages?cursor=BAD"],
    ["post", "/chats/:direct/messages", { content: "x", replyTo: "BAD" }],
    ["post", "/chats/direct", { targetUserId: "BAD" }],
    ["post", "/chats/group", { name: "Team", members: ["BAD", ":third"] }],
    ["post", "/chats/:group/members", { members: ["BAD"] }],
    ["post", "/reports", { targetType: "user", targetId: "BAD", reason: "spam" }],
  ])("%s %s %j is a 422", async (method, path, body) => {
    for (const id of bad) {
      const filled = body && JSON.parse(JSON.stringify(body).replace("BAD", id));
      expect((await call(method, path.replace("BAD", id), filled)).status, id).toBe(422);
    }
  });

  it("admin routes too", async () => {
    await makeAdmin(me);
    await call("post", "/admin/users/nope/ban", { reason: "spam" }).expect(404);
    await call("post", "/admin/reports/nope/reporter", { reason: "contact" }).expect(404);
    await call("patch", "/reports/nope", { status: "reviewed" }).expect(404);
  });
});

describe("socket errors (S30)", () => {
  it("a database error reaches the client as a plain message", async () => {
    const socket = await connect(me);
    vi.spyOn(Message.prototype, "save").mockRejectedValue(
      new Error("E11000 duplicate key error collection: chatapp.messages"),
    );
    const ack = await emitWithAck(socket, "message:send", { chatId: ids[":direct"], content: "x" });
    expect(ack).toEqual({ ok: false, error: UNEXPECTED_ERROR });

    vi.spyOn(Message, "findById").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 10.0.0.1:27017");
    });
    const error = waitFor<{ message: string }>(socket, "error");
    socket.emit("message:delete", { messageId: ids[":message"] });
    expect(await error).toEqual({ message: UNEXPECTED_ERROR });
  });

  it("messages meant for people still get through", async () => {
    const socket = await connect(third);
    const ack = await emitWithAck(socket, "message:send", { chatId: ids[":direct"], content: "x" });
    expect(ack).toEqual({ ok: false, error: "You are not a member of this chat" });
  });
});
