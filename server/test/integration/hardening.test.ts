import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import app from "../../app.ts";
import { Chat } from "../../models/chat.model.ts";
import { Message } from "../../models/message.model.ts";
import { User } from "../../models/user.model.ts";
import { redisClient, userProfileCacheKey } from "../../config/redis.ts";
import { USER_LIMITS } from "../../services/rateLimit.service.ts";
import { RATE_LIMITED } from "../../middlewares/userLimit.middleware.ts";
import { useTestDb } from "../helpers/db.ts";
import { useSocketServer, sleep } from "../helpers/sockets.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { createDirectChat } from "../helpers/chat.ts";
import type { MessageAck } from "../../types/index.ts";

// Milestone 5: socket payload validation and rate limits, server-decided
// message types, unique DMs, cache invalidation, health and request ids.

useTestDb();
const { connect, waitFor, record } = useSocketServer();

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.accessToken}` });

const sendWithAck = (
  socket: Awaited<ReturnType<typeof connect>>,
  event: string,
  payload: unknown,
): Promise<MessageAck> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no ack for ${event}`)), 3000);
    socket.emit(event, payload, (res: MessageAck) => {
      clearTimeout(t);
      resolve(res);
    });
  });

describe("socket payload validation (S3)", () => {
  const junk: unknown[] = [
    undefined,
    null,
    42,
    "a string",
    [],
    { chatId: 123, content: "hi" },
    { chatId: "not-an-id", content: "hi" },
    { chatId: { $ne: null }, content: "hi" }, // operator injection
    { chatId: "0123456789abcdef01234567" }, // no content
    { chatId: "0123456789abcdef01234567", content: "   " },
    { chatId: "0123456789abcdef01234567", content: "x".repeat(5001) },
    { chatId: "0123456789abcdef01234567", content: { toString: "hi" } },
    { chatId: "0123456789abcdef01234567", content: "hi", replyTo: "nope" },
    { chatId: "0123456789abcdef01234567", content: "hi", clientId: "../../etc" },
  ];

  it.each(junk.map((p) => [JSON.stringify(p) ?? String(p), p]))(
    "message:send rejects %s with an error ack and saves nothing",
    async (_label, payload) => {
      const user = await createTestUser();
      const socket = await connect(user);
      const res = await sendWithAck(socket, "message:send", payload);
      expect(res.ok).toBe(false);
      expect(await Message.countDocuments()).toBe(0);
    },
  );

  it("an ack-only emit (no payload) still gets an error ack", async () => {
    const socket = await connect(await createTestUser());
    const res = await new Promise<MessageAck>((resolve) =>
      socket.emit("message:send", (r: MessageAck) => resolve(r)),
    );
    expect(res.ok).toBe(false);
  });

  it("refuses image and system types over the socket (S2)", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const socket = await connect(a);
    for (const type of ["image", "system"]) {
      const res = await sendWithAck(socket, "message:send", {
        chatId: chat._id,
        content: "https://evil.example/x.png",
        type,
      });
      expect(res).toEqual({ ok: false, error: "Only text messages can be sent here" });
    }
    expect(await Message.countDocuments({ type: { $ne: "text" } })).toBe(0);
  });

  it("edit, delete, react and typing with bad payloads don't crash the socket", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const sa = await connect(a);
    const sb = await connect(b);
    const errors = record<{ message: string }>(sa, "error");
    const typing = record(sb, "typing:start");

    expect((await sendWithAck(sa, "message:edit", { messageId: 5, content: "x" })).ok).toBe(false);
    sa.emit("message:delete", { messageId: { $gt: "" } });
    sa.emit("message:react", { messageId: "0123456789abcdef01234567", emoji: "x".repeat(50) });
    sa.emit("typing:start", { chatId: ["array"] });
    sa.emit("message:read", "nope");
    sa.emit("auth:refresh", { not: "a token" });
    await sleep(200);

    expect(errors.length).toBe(2); // delete + react report back; typing/read drop quietly
    expect(typing).toHaveLength(0);

    // Still connected and working
    const ok = await sendWithAck(sa, "message:send", { chatId: chat._id, content: "still here" });
    expect(ok.ok).toBe(true);
  });
});

describe("REST message types (S2)", () => {
  it("POST /messages refuses type image or system", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    for (const type of ["image", "system"]) {
      const res = await request(app)
        .post(`/api/chats/${chat._id}/messages`)
        .set(auth(a))
        .send({ content: "fake", type });
      expect(res.status).toBe(422);
    }
  });
});

describe("socket rate limits (S3)", () => {
  it("message:send allows a burst, then refuses with a clear error", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const socket = await connect(a);
    const burst = USER_LIMITS["message:send"].capacity;

    const results = await Promise.all(
      Array.from({ length: burst + 5 }, (_, i) =>
        sendWithAck(socket, "message:send", { chatId: chat._id, content: `m${i}` }),
      ),
    );
    const refused = results.filter((r) => !r.ok);
    expect(results.filter((r) => r.ok)).toHaveLength(burst);
    expect(refused.length).toBeGreaterThanOrEqual(5);
    expect(refused[0]).toEqual({ ok: false, error: RATE_LIMITED });
    expect(await Message.countDocuments({ chat: chat._id })).toBe(burst);
  });

  it("the budget is per user, shared by all their sockets", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const [s1, s2] = await Promise.all([connect(a), connect(a)]);
    const burst = USER_LIMITS["message:send"].capacity;

    const results = await Promise.all(
      Array.from({ length: burst + 4 }, (_, i) =>
        sendWithAck(i % 2 ? s1 : s2, "message:send", { chatId: chat._id, content: `m${i}` }),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(burst);
  });

  it("refills over time", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const socket = await connect(a);
    const { capacity, perSecond } = USER_LIMITS["message:send"];

    await Promise.all(
      Array.from({ length: capacity }, (_, i) =>
        sendWithAck(socket, "message:send", { chatId: chat._id, content: `m${i}` }),
      ),
    );
    // On a slow machine the burst itself can outlast a refill tick, so drain what refilled
    // meanwhile: within a few more sends one must be refused
    let refused = false;
    for (let i = 0; i < capacity && !refused; i++) {
      refused = !(await sendWithAck(socket, "message:send", { chatId: chat._id, content: `x${i}` }))
        .ok;
    }
    expect(refused).toBe(true);
    await sleep(1000 / perSecond + 100);
    expect((await sendWithAck(socket, "message:send", { chatId: chat._id, content: "y" })).ok).toBe(
      true,
    );
  });

  it("a typing flood reaches the other side at most `capacity` times", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const sa = await connect(a);
    const sb = await connect(b);
    const seen = record(sb, "typing:start");

    const started = Date.now();
    for (let i = 0; i < 100; i++) sa.emit("typing:start", { chatId: chat._id });
    // Wait for delivery rather than a fixed time (slow under load), then let stragglers land
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0), { timeout: 5000 });
    await sleep(300);
    const { capacity, perSecond } = USER_LIMITS["typing:start"];
    // What came back meanwhile is allowed too; on a busy machine that takes a while
    const refilled = Math.ceil(((Date.now() - started) / 1000) * perSecond);
    expect(seen.length).toBeLessThanOrEqual(capacity + refilled);
  });
});

describe("unique direct chats (S8)", () => {
  it("concurrent starts by both people produce one chat", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        request(app)
          .post("/api/chats/direct")
          .set(auth(i % 2 ? a : b))
          .send({ targetUserId: i % 2 ? b._id : a._id }),
      ),
    );
    for (const r of results) expect([200, 201]).toContain(r.status);
    expect(new Set(results.map((r) => r.body.data._id)).size).toBe(1);
    expect(await Chat.countDocuments({ type: "direct" })).toBe(1);
  });

  it("the index refuses a second DM for the same pair", async () => {
    await Chat.syncIndexes();
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await createDirectChat(a, b);
    const key = [a._id, b._id].sort().join(":");
    await expect(
      Chat.create({ type: "direct", members: [b._id, a._id], createdBy: b._id, directKey: key }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("still finds DMs created before directKey existed", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const legacy = await Chat.create({ type: "direct", members: [a._id, b._id], createdBy: a._id });
    const res = await request(app)
      .post("/api/chats/direct")
      .set(auth(b))
      .send({ targetUserId: a._id });
    expect(res.body.data._id).toBe(String(legacy._id));
  });
});

describe("indexes back the main queries", () => {
  it("chat list, history and unread counts use an index, not a collection scan", async () => {
    await Promise.all([Chat.syncIndexes(), Message.syncIndexes()]);
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const chatId = new mongoose.Types.ObjectId(chat._id);

    const usesIndex = (plan: unknown) => {
      const text = JSON.stringify(plan);
      return text.includes("IXSCAN") && !text.includes("COLLSCAN");
    };

    const list = await Chat.find({ members: a._id, isActive: true })
      .sort({ updatedAt: -1, _id: -1 })
      .explain();
    const history = await Message.find({ chat: chatId }).sort({ _id: -1 }).limit(30).explain();
    const unread = await Message.find({ chat: chatId, createdAt: { $gt: new Date(0) } }).explain();

    expect(usesIndex(list)).toBe(true);
    expect(usesIndex(history)).toBe(true);
    expect(usesIndex(unread)).toBe(true);
  });
});

describe("chat list", () => {
  it("pages with limit + before, newest first, without internal fields", async () => {
    const [me, ...others] = await Promise.all(Array.from({ length: 4 }, () => createTestUser()));
    for (const o of others) {
      await createDirectChat(me, o);
      await sleep(15);
    }

    const page1 = await request(app).get("/api/chats?limit=2").set(auth(me));
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.data[0]).not.toHaveProperty("directKey");

    const before = page1.body.data[1].updatedAt;
    const page2 = await request(app)
      .get(`/api/chats?limit=2&before=${encodeURIComponent(before)}`)
      .set(auth(me));
    expect(page2.body.data).toHaveLength(1);

    const all = await request(app).get("/api/chats").set(auth(me));
    expect(all.body.data.map((c: { _id: string }) => c._id)).toEqual(
      [...page1.body.data, ...page2.body.data].map((c: { _id: string }) => c._id),
    );
  });

  it("rejects a bad page size", async () => {
    const me = await createTestUser();
    expect((await request(app).get("/api/chats?limit=1000").set(auth(me))).status).toBe(422);
  });
});

describe("profile cache invalidation", () => {
  it("clears the cached profile on any write to the user", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await request(app).get("/api/users/me").set(auth(a)); // fills the cache
    expect(await redisClient.get(userProfileCacheKey(a._id))).not.toBeNull();

    // A write from a path that never touched the cache itself
    await User.updateOne({ _id: a._id }, { $set: { lastSeen: new Date() } });
    expect(await redisClient.get(userProfileCacheKey(a._id))).toBeNull();

    // Block list is fresh on the next read (it used to be served stale)
    await request(app).post(`/api/users/block/${b._id}`).set(auth(a));
    const me = await request(app).get("/api/users/me").set(auth(a));
    expect(me.body.data.blockedUsers).toEqual([b._id]);
  });

  it("is cleared by document saves too", async () => {
    const a = await createTestUser();
    await request(app).get(`/api/users/${a._id}`).set(auth(a));
    const doc = await User.findById(a._id);
    doc!.name = "Renamed";
    await doc!.save();
    const res = await request(app).get(`/api/users/${a._id}`).set(auth(a));
    expect(res.body.data.name).toBe("Renamed");
  });
});

describe("health and request context", () => {
  it("/health reports Mongo and Redis", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual({ mongo: "up", redis: "up" });
  });

  it("/health is 503 when Redis is down", async () => {
    const ping = redisClient.ping.bind(redisClient);
    (redisClient as unknown as { ping: () => Promise<string> }).ping = async () => {
      throw new Error("down");
    };
    try {
      const res = await request(app).get("/health");
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ status: "DEGRADED", checks: { redis: "down" } });
    } finally {
      (redisClient as unknown as { ping: typeof ping }).ping = ping;
    }
  });

  it("returns a request id, reusing a well-formed incoming one", async () => {
    const fresh = await request(app).get("/health");
    expect(fresh.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);

    const passed = await request(app).get("/health").set("X-Request-Id", "edge-12345678");
    expect(passed.headers["x-request-id"]).toBe("edge-12345678");

    const junk = await request(app).get("/health").set("X-Request-Id", "bad id <script>");
    expect(junk.headers["x-request-id"]).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  });

  it("refuses oversized and malformed JSON bodies with 4xx, not 500", async () => {
    const big = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ email: "a@b.c", password: "x".repeat(200_000) }));
    expect(big.status).toBe(413);

    const bad = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(bad.status).toBe(400);
  });
});

// Unused import guard: waitFor is part of the helper API used elsewhere
void waitFor;
