import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { Chat } from "../../models/chat.model.ts";
import { Message } from "../../models/message.model.ts";
import { PhotoDeletion } from "../../models/photoDeletion.model.ts";
import { Report } from "../../models/report.model.ts";
import { User } from "../../models/user.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, makeAdmin, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat, createGroupChat, listMessages } from "../helpers/chat.ts";
import { makePng } from "../helpers/images.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import { readableContent } from "../../utils/messageBox.ts";
import type { ChatDTO, MessageDTO } from "../../types/index.ts";

// Milestone 14: deleting for me or everyone, clearing, disappearing messages, the
// evidence a report keeps (S23), and your data (S37).

vi.hoisted(() => {
  process.env.UPLOAD_DRIVER = "memory";
});
const { default: app } = await import("../../app.ts");
const { sweepOnce, sweepWithLock } = await import("../../services/sweeper.service.ts");
const { redisClient } = await import("../../config/redis.ts");
const uploads = await import("../../services/upload.service.ts");
const { readPrivateFromMemory } = await import("../../services/memoryUpload.service.ts");

useTestDb();
const { connect, waitFor, record } = useSocketServer();
afterEach(() => vi.restoreAllMocks());

const DAY = 24 * 60 * 60;

const send = async (from: TestUser, chatId: string, content: string, replyTo?: string) => {
  const res = await request(app)
    .post(`/api/chats/${chatId}/messages`)
    .set(authHeader(from))
    .send({ content, ...(replyTo && { replyTo }) });
  expect(res.status).toBe(201);
  return res.body.data as MessageDTO;
};
const sendPhoto = async (from: TestUser, chatId: string): Promise<MessageDTO> => {
  const res = await request(app)
    .post(`/api/chats/${chatId}/messages/image`)
    .set(authHeader(from))
    .attach("image", makePng(), { filename: "p.png", contentType: "image/png" });
  expect(res.status).toBe(201);
  return res.body.data;
};
const del = (user: TestUser, messageId: string, scope?: "me" | "everyone") =>
  request(app)
    .delete(`/api/messages/${messageId}${scope ? `?scope=${scope}` : ""}`)
    .set(authHeader(user));
const chatsOf = async (user: TestUser): Promise<ChatDTO[]> =>
  (await request(app).get("/api/chats").set(authHeader(user)).expect(200)).body.data;
const chatOf = async (user: TestUser, chatId: string) =>
  (await chatsOf(user)).find((c) => c._id === chatId);
const setTimer = (user: TestUser, chatId: string, seconds: number) =>
  request(app).put(`/api/chats/${chatId}/timer`).set(authHeader(user)).send({ seconds });
const report = (by: TestUser, messageId: string) =>
  request(app)
    .post("/api/reports")
    .set(authHeader(by))
    .send({ targetType: "message", targetId: messageId, reason: "harassment" });
const adminReports = async (admin: TestUser) =>
  (await request(app).get("/api/reports").set(authHeader(admin)).expect(200)).body.data.reports;
/** Moves a message's expiry into the past, as if its time had run out */
const expireNow = (...ids: string[]) =>
  Message.updateMany({ _id: { $in: ids } }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
const fileOf = async (messageId: string) =>
  (await Message.findById(messageId).lean())?.image?.publicId;

const pair = async () => {
  const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
  return { a, b, chat: await createDirectChat(a, b) };
};

// ─── Evidence (S23) ───────────────────────────────────────────────────────────

describe("reporting a message", () => {
  it("keeps a copy of it and the 5 before it, which outlives deleting it", async () => {
    const [admin] = await Promise.all([createTestUser()]);
    await makeAdmin(admin);
    const { a, b, chat } = await pair();
    for (let i = 1; i <= 7; i += 1) await send(i % 2 ? b : a, chat._id, `line ${i}`);
    const bad = await send(b, chat._id, "the threat");
    await report(a, bad._id).expect(201);
    await del(b, bad._id, "everyone").expect(200);

    const [r] = await adminReports(admin);
    expect(r.message).toMatchObject({ _id: bad._id, content: "the threat", isDeleted: true });
    expect(r.user.name).toBe((await User.findById(b._id))!.name);
    expect(r.evidence.map((e: { content: string }) => e.content)).toEqual([
      "line 3",
      "line 4",
      "line 5",
      "line 6",
      "line 7",
      "the threat",
    ]);
    expect(r.evidence.at(-1).reported).toBe(true);
    // Nowhere else
    expect(await Message.findById(bad._id).lean()).toMatchObject({ content: "" });
  });

  it("is only for people in the chat, who can see the message", async () => {
    const { b, chat } = await pair();
    const outsider = await createTestUser();
    const msg = await send(b, chat._id, "hi");
    await report(outsider, msg._id).expect(404);
  });

  it("leaves out what the reporter deleted for themselves or cleared", async () => {
    const { a, b, chat } = await pair();
    const old = await send(b, chat._id, "before clearing");
    await request(app).post(`/api/chats/${chat._id}/clear`).set(authHeader(a)).expect(200);
    await report(a, old._id).expect(404);
    const hidden = await send(b, chat._id, "hidden one");
    await del(a, hidden._id, "me").expect(200);
    const target = await send(b, chat._id, "reported");
    await report(a, target._id).expect(201);
    const saved = await Report.findOne({ targetId: target._id }).lean();
    expect(saved!.evidence!.map((e) => readableContent(e))).toEqual(["reported"]);
  });

  it("keeps a photo for the admin after the message expires, and lets it go 90 days after closing", async () => {
    const admin = await createTestUser();
    await makeAdmin(admin);
    const { a, b, chat } = await pair();
    await setTimer(a, chat._id, DAY).expect(200);
    const photo = await sendPhoto(b, chat._id);
    const file = (await fileOf(photo._id))!;
    await report(a, photo._id).expect(201);

    await expireNow(photo._id);
    await sweepOnce();
    expect(await Message.findById(photo._id)).toBeNull();
    // The file stays for the evidence, and the admin's link still works
    expect(readPrivateFromMemory(file)).not.toBeNull();
    const [r] = await adminReports(admin);
    const kept = r.evidence.at(-1);
    expect(kept).toMatchObject({ type: "image", reported: true });
    await request(app).get(kept.content).expect(200);

    await request(app)
      .patch(`/api/reports/${r._id}`)
      .set(authHeader(admin))
      .send({ status: "resolved" })
      .expect(200);
    const closed = await Report.findById(r._id).lean();
    expect(closed!.evidenceUntil!.getTime() - Date.now()).toBeGreaterThan(89 * DAY * 1000);

    await Report.updateOne({ _id: r._id }, { evidenceUntil: new Date(Date.now() - 1000) });
    const result = await sweepOnce();
    expect(result.evidence).toBe(1);
    expect((await Report.findById(r._id).lean())!.evidence).toBeUndefined();
    expect(readPrivateFromMemory(file)).toBeNull();
    await request(app).get(kept.content).expect(404);
  });
});

// ─── Delete for everyone ──────────────────────────────────────────────────────

describe("delete for everyone", () => {
  it("removes the photo file too, and its link stops working", async () => {
    const { a, b, chat } = await pair();
    const photo = await sendPhoto(a, chat._id);
    const file = (await fileOf(photo._id))!;
    const link = (await listMessages(b, chat._id)).find((m) => m._id === photo._id)!.content;
    await request(app).get(link).expect(200);

    await del(a, photo._id).expect(200);
    await request(app).get(link).expect(404);
    expect(readPrivateFromMemory(file)).toBeNull();
    expect(await PhotoDeletion.countDocuments()).toBe(0);
  });

  it("tries again later when storage is down", async () => {
    const { a, chat } = await pair();
    const photo = await sendPhoto(a, chat._id);
    const file = (await fileOf(photo._id))!;
    const destroy = vi.spyOn(uploads, "destroyPhoto").mockRejectedValueOnce(new Error("503"));

    await del(a, photo._id).expect(200);
    const job = await PhotoDeletion.findOne({ publicId: file }).lean();
    expect(job).toMatchObject({ attempts: 1, lastError: "503" });
    expect(job!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(readPrivateFromMemory(file)).not.toBeNull();

    await PhotoDeletion.updateOne({ publicId: file }, { nextAttemptAt: new Date() });
    destroy.mockRestore();
    expect((await sweepOnce()).photos).toBe(1);
    expect(readPrivateFromMemory(file)).toBeNull();
    expect(await PhotoDeletion.countDocuments()).toBe(0);
  });

  it("lets a group admin remove anyone's message, and nobody else", async () => {
    const [owner, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const group = await createGroupChat(owner, [b, c]);
    const msg = await send(b, group._id, "spam");
    await del(c, msg._id).expect(403);

    const socket = await connect(c);
    const told = waitFor<{ messageId: string; removedByAdmin?: true }>(socket, "message:deleted");
    const res = await del(owner, msg._id).expect(200);
    expect(res.body.data).toMatchObject({ isDeleted: true, content: "", removedByAdmin: true });
    expect(await told).toMatchObject({ messageId: msg._id, removedByAdmin: true });
    const seen = (await listMessages(c, group._id)).find((m) => m._id === msg._id);
    expect(seen).toMatchObject({ isDeleted: true, removedByAdmin: true });
  });

  it("can't touch group notices", async () => {
    const [owner, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const group = await createGroupChat(owner, [b, c]);
    const notice = (await listMessages(owner, group._id)).find((m) => m.type === "system")!;
    await del(owner, notice._id, "everyone").expect(400);
    await del(owner, notice._id, "me").expect(200);
  });
});

// ─── Delete for me ────────────────────────────────────────────────────────────

describe("delete for me", () => {
  it("hides the message from every read path, for that person only", async () => {
    const { a, b, chat } = await pair();
    const first = await send(b, chat._id, "keep");
    const gone = await send(b, chat._id, "hide me");
    const reply = await send(b, chat._id, "about that", gone._id);
    const last = await send(b, chat._id, "latest");

    const mine = await connect(a);
    const hidden = waitFor<{ chatId: string; messageIds: string[] }>(mine, "message:hidden");
    await request(app)
      .post("/api/messages/delete")
      .set(authHeader(a))
      .send({ messageIds: [gone._id, last._id], scope: "me" })
      .expect(200);
    const told = await hidden;
    expect(told.chatId).toBe(chat._id);
    expect(told.messageIds.sort()).toEqual([gone._id, last._id].sort());

    const history = await listMessages(a, chat._id);
    expect(history.map((m) => m.content)).toEqual(["keep", "about that"]);
    // The quote reads as deleted, without the text
    expect(history[1].replyTo).toMatchObject({ isDeleted: true, content: "" });
    // The preview is the newest one they can still see, and unread doesn't count the rest
    const listed = await chatOf(a, chat._id);
    expect(listed!.lastMessage!._id).toBe(reply._id);
    expect(listed!.unreadCount).toBe(2);
    // The other person still has everything
    expect((await listMessages(b, chat._id)).length).toBe(4);
    expect((await chatOf(b, chat._id))!.lastMessage!._id).toBe(last._id);
    expect(first).toBeTruthy();
  });

  it("works on other people's messages, and stops their photo for you", async () => {
    const { a, b, chat } = await pair();
    const photo = await sendPhoto(b, chat._id);
    const link = (await listMessages(a, chat._id)).find((m) => m._id === photo._id)!.content;
    await del(a, photo._id, "me").expect(200);
    await request(app).get(link).expect(404);
    // Not theirs to delete for everyone
    await del(a, photo._id, "everyone").expect(403);
  });

  it("is refused for messages outside your chats, and several chats at once", async () => {
    const { b, chat } = await pair();
    const other = await pair();
    const outsider = await createTestUser();
    const m1 = await send(b, chat._id, "x");
    const m2 = await send(other.b, other.chat._id, "y");
    await del(outsider, m1._id, "me").expect(404);
    await request(app)
      .post("/api/messages/delete")
      .set(authHeader(b))
      .send({ messageIds: [m1._id, m2._id], scope: "me" })
      .expect(400);
  });
});

// ─── Clear and delete chat ────────────────────────────────────────────────────

describe("clearing and deleting a chat", () => {
  it("clearing hides what came before from you only", async () => {
    const { a, b, chat } = await pair();
    await send(b, chat._id, "old");
    await request(app).post(`/api/chats/${chat._id}/clear`).set(authHeader(a)).expect(200);
    expect(await listMessages(a, chat._id)).toEqual([]);
    expect((await chatOf(a, chat._id))!.lastMessage).toBeNull();
    expect((await listMessages(b, chat._id)).length).toBe(1);

    await send(b, chat._id, "new");
    expect((await listMessages(a, chat._id)).map((m) => m.content)).toEqual(["new"]);
  });

  it("deleting takes it out of your list until the next message, which brings it back fresh", async () => {
    const { a, b, chat } = await pair();
    await send(b, chat._id, "old");
    const socket = await connect(a);
    const removed = waitFor<{ chatId: string; hidden?: true }>(socket, "chat:removed");
    await request(app).delete(`/api/chats/${chat._id}`).set(authHeader(a)).expect(200);
    expect(await removed).toEqual({ chatId: chat._id, hidden: true });
    expect(await chatOf(a, chat._id)).toBeUndefined();
    expect(await chatOf(b, chat._id)).toBeDefined();

    await send(b, chat._id, "hello again");
    const back = await chatOf(a, chat._id);
    expect(back!.lastMessage!.content).toBe("hello again");
    expect((await listMessages(a, chat._id)).map((m) => m.content)).toEqual(["hello again"]);
  });

  it("brings a deleted chat back when you open it yourself", async () => {
    const { a, b, chat } = await pair();
    await request(app).delete(`/api/chats/${chat._id}`).set(authHeader(a)).expect(200);
    await request(app)
      .post("/api/chats/direct")
      .set(authHeader(a))
      .send({ targetUserId: b._id })
      .expect(200);
    expect(await chatOf(a, chat._id)).toBeDefined();
  });

  it("isn't how you leave a group", async () => {
    const [owner, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const group = await createGroupChat(owner, [b, c]);
    await request(app).delete(`/api/chats/${group._id}`).set(authHeader(b)).expect(400);
  });
});

// ─── Disappearing messages ────────────────────────────────────────────────────

describe("disappearing messages", () => {
  it("a timer change applies to new messages only, and is recorded in the chat", async () => {
    const { a, b, chat } = await pair();
    const before = await send(a, chat._id, "stays");
    const res = await setTimer(b, chat._id, 7 * DAY).expect(200);
    expect(res.body.data.disappearAfter).toBe(7 * DAY);
    const after = await send(a, chat._id, "goes");

    expect(before.expiresAt).toBeUndefined();
    expect(Date.parse(after.expiresAt!) - Date.parse(after.createdAt)).toBeCloseTo(
      7 * DAY * 1000,
      -3,
    );
    const notice = (await listMessages(a, chat._id)).find((m) => m.type === "system")!;
    expect(notice.system).toMatchObject({ event: "timer_changed", value: String(7 * DAY) });
    expect(notice.expiresAt).toBeUndefined();

    await setTimer(a, chat._id, 3600).expect(422);
  });

  it("only admins change it in a group", async () => {
    const [owner, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const group = await createGroupChat(owner, [b, c]);
    await setTimer(b, group._id, DAY).expect(403);
    await setTimer(owner, group._id, DAY).expect(200);
  });

  it("an expired message is gone from reads before the sweeper gets to it", async () => {
    const { a, b, chat } = await pair();
    await setTimer(a, chat._id, DAY).expect(200);
    const msg = await send(a, chat._id, "soon gone");
    await expireNow(msg._id);
    expect((await listMessages(b, chat._id)).some((m) => m._id === msg._id)).toBe(false);
    const listed = await chatOf(b, chat._id);
    expect(listed!.lastMessage!.type).toBe("system");
    expect(listed!.unreadCount).toBe(0);
    await del(a, msg._id).expect(404);
  });

  it("the sweeper deletes messages and photos, fixes the preview and tells members", async () => {
    const { a, b, chat } = await pair();
    await setTimer(a, chat._id, DAY).expect(200);
    const text = await send(a, chat._id, "bye");
    const photo = await sendPhoto(a, chat._id);
    const file = (await fileOf(photo._id))!;
    const reply = await send(b, chat._id, "replying");
    await Message.updateOne({ _id: reply._id }, { replyTo: text._id });
    await expireNow(text._id, photo._id);

    const socket = await connect(b);
    const told = waitFor<{ chatId: string; messageIds: string[] }>(socket, "message:expired");
    expect((await sweepOnce()).expired).toBe(2);
    expect((await told).messageIds.sort()).toEqual([text._id, photo._id].sort());
    expect(await Message.countDocuments({ _id: { $in: [text._id, photo._id] } })).toBe(0);
    expect(readPrivateFromMemory(file)).toBeNull();
    // The reply stays, without a quote
    const kept = (await listMessages(b, chat._id)).find((m) => m._id === reply._id);
    expect(kept!.replyTo).toBeNull();

    // The newest one gone was the preview: it now points at what's left
    await expireNow(reply._id);
    await sweepOnce();
    const doc = await Chat.findById(chat._id).lean();
    const notice = await Message.findOne({ chat: chat._id, type: "system" }).sort({ _id: -1 });
    expect(String(doc!.lastMessage)).toBe(String(notice!._id));
  });

  it("a sweep that dies halfway is finished by the next one", async () => {
    const { a, chat } = await pair();
    await setTimer(a, chat._id, DAY).expect(200);
    const photo = await sendPhoto(a, chat._id);
    const file = (await fileOf(photo._id))!;
    await expireNow(photo._id);

    vi.spyOn(Message, "deleteMany").mockImplementationOnce(() => {
      throw new Error("process killed");
    });
    await expect(sweepOnce()).rejects.toThrow("expire messages");
    // The preview was already moved off it, and the photo is queued or gone
    expect(String((await Chat.findById(chat._id).lean())!.lastMessage)).not.toBe(photo._id);

    await sweepOnce();
    expect(await Message.findById(photo._id)).toBeNull();
    expect(readPrivateFromMemory(file)).toBeNull();
  });

  it("a step that keeps failing doesn't stop the others", async () => {
    await PhotoDeletion.create({
      publicId: "orphan-photo",
      attempts: 1,
      nextAttemptAt: new Date(Date.now() - 1000),
    });
    vi.spyOn(Message, "find").mockImplementation(() => {
      throw new Error("messages down");
    });
    await expect(sweepOnce()).rejects.toThrow("expire messages");
    // The photo queue still had its turn
    expect(await PhotoDeletion.findOne({ publicId: "orphan-photo" })).toBeNull();
  });

  it("one node sweeps at a time", async () => {
    await redisClient.set("sweeper:lock", "another node", "PX", 60_000);
    expect(await sweepWithLock()).toBeNull();
    await redisClient.del("sweeper:lock");
    expect(await sweepWithLock()).toEqual({ expired: 0, photos: 0, evidence: 0 });
    expect(await redisClient.get("sweeper:lock")).toBeNull();
  });

  it("new chats take the starter's default timer from Settings", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await request(app)
      .patch("/api/users/me/privacy")
      .set(authHeader(a))
      .send({ defaultTimer: 90 * DAY })
      .expect(200);
    const chat = await createDirectChat(a, b);
    expect(chat.disappearAfter).toBe(90 * DAY);
    const msg = await send(b, chat._id, "hi");
    expect(msg.expiresAt).toBeDefined();
    await request(app)
      .patch("/api/users/me/privacy")
      .set(authHeader(a))
      .send({ defaultTimer: 5 })
      .expect(422);
  });

  it("clients get the expiry with each message, and others' sockets see the change", async () => {
    const { a, b, chat } = await pair();
    const socket = await connect(b);
    const updates = record<ChatDTO>(socket, "chat:updated");
    await setTimer(a, chat._id, DAY).expect(200);
    const live = waitFor<MessageDTO>(socket, "message:new");
    await send(a, chat._id, "timed");
    expect((await live).expiresAt).toBeDefined();
    expect(updates.at(-1)?.disappearAfter).toBe(DAY);
  });
});

// ─── Your data (S37) ──────────────────────────────────────────────────────────

describe("your data", () => {
  it("exports what you sent, without what you deleted for yourself", async () => {
    const { a, b, chat } = await pair();
    await send(a, chat._id, "mine");
    const hidden = await send(a, chat._id, "hidden");
    await send(b, chat._id, "theirs");
    await del(a, hidden._id, "me").expect(200);
    await sendPhoto(a, chat._id);

    const res = await request(app).get("/api/users/me/export").set(authHeader(a)).expect(200);
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.body.account._id).toBe(a._id);
    expect(res.body.account.password).toBeUndefined();
    expect(res.body.messages.map((m: { text?: string }) => m.text ?? "photo")).toEqual([
      "mine",
      "photo",
    ]);
    await request(app).get(res.body.messages[1].photo).expect(200);
    expect(res.body.chats[0].members).toHaveLength(2);
    expect(res.body.sessions.length).toBeGreaterThan(0);
  });

  it("deleting the account can take every message and photo with it", async () => {
    const { a, b, chat } = await pair();
    await send(a, chat._id, "remember me");
    const photo = await sendPhoto(a, chat._id);
    const file = (await fileOf(photo._id))!;
    await request(app)
      .delete("/api/users/me")
      .set(authHeader(a))
      .send({ password: a.password, deleteMessages: true })
      .expect(200);

    const left = await listMessages(b, chat._id);
    expect(left.every((m) => m.isDeleted && m.content === "")).toBe(true);
    expect(readPrivateFromMemory(file)).toBeNull();
  });

  it("without asking, the messages stay", async () => {
    const { a, b, chat } = await pair();
    await send(a, chat._id, "still here");
    await request(app)
      .delete("/api/users/me")
      .set(authHeader(a))
      .send({ password: a.password })
      .expect(200);
    expect((await listMessages(b, chat._id))[0].content).toBe("still here");
  });
});
