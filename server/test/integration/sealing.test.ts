import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { env } from "../../config/env.ts";
import { Message } from "../../models/message.model.ts";
import { ModerationLog } from "../../models/moderationLog.model.ts";
import { Report } from "../../models/report.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, makeAdmin, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat, listMessages } from "../helpers/chat.ts";
import {
  openText,
  readableContent,
  resetMessageKeys,
  sealText,
  UNREADABLE_TEXT,
} from "../../utils/messageBox.ts";
import { sealPlaintextMessages } from "../../services/messageSealing.service.ts";

// Message text at rest in chats that aren't end-to-end encrypted, and the moderators'
// way of reading chats (services/adminChat.service.ts)

useTestDb();

const mutableEnv = env as unknown as {
  messageEncryptionKey: string;
  messageEncryptionPreviousKeys: string[];
};
afterEach(() => {
  mutableEnv.messageEncryptionKey = "";
  mutableEnv.messageEncryptionPreviousKeys = [];
  resetMessageKeys();
});

const send = async (from: TestUser, chatId: string, content: string) => {
  const res = await request(app)
    .post(`/api/chats/${chatId}/messages`)
    .set(authHeader(from))
    .send({ content });
  expect(res.status).toBe(201);
  return res.body.data as { _id: string; content: string };
};

const pair = async () => {
  const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
  const chat = await createDirectChat(a, b);
  return { a, b, chat };
};

describe("sealing message text at rest", () => {
  it("never stores the text in the open, and serves it back readable", async () => {
    const { a, b, chat } = await pair();
    const sent = await send(a, chat._id, "  meet at the usual place  ");
    expect(sent.content).toBe("meet at the usual place");

    const raw = await Message.findById(sent._id).lean();
    expect(raw!.sealed).toBe(true);
    expect(raw!.content).not.toContain("usual place");
    expect(openText(raw!.content)).toBe("meet at the usual place");

    const seen = await listMessages(b, chat._id);
    expect(seen.map((m: { content: string }) => m.content)).toContain("meet at the usual place");
  });

  it("seals edits, quotes stay readable, and unchanged edits aren't marked", async () => {
    const { a, b, chat } = await pair();
    const first = await send(a, chat._id, "first");
    await request(app)
      .patch(`/api/messages/${first._id}`)
      .set(authHeader(a))
      .send({ content: "first" })
      .expect(200)
      .expect((res) => expect(res.body.data.editedAt).toBeNull());
    await request(app)
      .patch(`/api/messages/${first._id}`)
      .set(authHeader(a))
      .send({ content: "edited text" })
      .expect(200);
    const raw = await Message.findById(first._id).lean();
    expect(raw!.content).not.toContain("edited");
    expect(readableContent(raw!)).toBe("edited text");

    const reply = await request(app)
      .post(`/api/chats/${chat._id}/messages`)
      .set(authHeader(b))
      .send({ content: "ok", replyTo: first._id })
      .expect(201);
    expect(reply.body.data.replyTo.content).toBe("edited text");
  });

  it("takes messages up to 5000 characters of any alphabet", async () => {
    const { a, chat } = await pair();
    await send(a, chat._id, "𝔸".repeat(2500)); // 5000 UTF-16 units, 10000 bytes
  });

  it("reads rows from before sealing, and the migration seals them", async () => {
    const { a, b, chat } = await pair();
    const sent = await send(a, chat._id, "placeholder");
    await Message.collection.updateOne(
      { _id: new (await import("mongoose")).Types.ObjectId(sent._id) },
      { $set: { content: "old plain text" }, $unset: { sealed: "" } },
    );
    expect((await listMessages(b, chat._id))[0].content).toBe("old plain text");

    expect(await sealPlaintextMessages(false)).toMatchObject({ messages: 1 });
    expect(await sealPlaintextMessages(true)).toMatchObject({ messages: 1 });
    expect(await sealPlaintextMessages(false)).toMatchObject({ messages: 0 });
    const raw = await Message.findById(sent._id).lean();
    expect(raw!.sealed).toBe(true);
    expect((await listMessages(b, chat._id))[0].content).toBe("old plain text");
  });

  it("opens messages sealed with a previous key, and marks ones it can't open", async () => {
    mutableEnv.messageEncryptionKey = "the-old-key-0123456789abcdefghijklmnop";
    resetMessageKeys();
    const old = sealText("from before the change");

    mutableEnv.messageEncryptionKey = "the-new-key-0123456789abcdefghijklmnop";
    resetMessageKeys();
    expect(readableContent({ content: old, sealed: true })).toBe(UNREADABLE_TEXT);

    mutableEnv.messageEncryptionPreviousKeys = ["the-old-key-0123456789abcdefghijklmnop"];
    resetMessageKeys();
    expect(readableContent({ content: old, sealed: true })).toBe("from before the change");
  });

  it("seals the copy a report keeps", async () => {
    const { a, b, chat } = await pair();
    const msg = await send(b, chat._id, "buy my watches");
    await request(app)
      .post("/api/reports")
      .set(authHeader(a))
      .send({ targetType: "message", targetId: msg._id, reason: "spam" })
      .expect(201);
    const saved = await Report.findOne({ targetId: msg._id }).lean();
    expect(saved!.evidence![0].content).not.toContain("watches");
    expect(readableContent(saved!.evidence![0])).toBe("buy my watches");
  });
});

describe("moderators reading chats", () => {
  it("lets an admin read any chat, with a reason that goes in the log", async () => {
    const [admin, { a, b, chat }] = await Promise.all([createTestUser(), pair()]);
    await makeAdmin(admin);
    await send(a, chat._id, "nobody reported this");
    await send(b, chat._id, "second");

    const res = await request(app)
      .post(`/api/admin/chats/${chat._id}/messages`)
      .set(authHeader(admin))
      .send({ reason: "Safety check" })
      .expect(200);
    expect(res.body.data.messages.map((m: { content: string }) => m.content)).toEqual([
      "second",
      "nobody reported this",
    ]);
    const log = await ModerationLog.findOne({ action: "chat_viewed" }).lean();
    expect(log).toMatchObject({ reason: "Safety check", targetType: "chat" });

    const chats = await request(app)
      .post(`/api/admin/users/${a._id}/chats`)
      .set(authHeader(admin))
      .send({ reason: "Pattern of abuse" })
      .expect(200);
    expect(chats.body.data.chats.map((c: { _id: string }) => c._id)).toEqual([chat._id]);
    expect(await ModerationLog.countDocuments({ action: "user_chats_viewed" })).toBe(1);
  });

  it("pages through older messages", async () => {
    const [admin, { a, chat }] = await Promise.all([createTestUser(), pair()]);
    await makeAdmin(admin);
    for (const text of ["1", "2", "3"]) await send(a, chat._id, text);
    const first = await request(app)
      .post(`/api/admin/chats/${chat._id}/messages`)
      .set(authHeader(admin))
      .send({ reason: "Looking", limit: 2 })
      .expect(200);
    expect(first.body.data.messages.map((m: { content: string }) => m.content)).toEqual(["3", "2"]);
    const older = await request(app)
      .post(`/api/admin/chats/${chat._id}/messages`)
      .set(authHeader(admin))
      .send({ reason: "Looking", limit: 2, cursor: first.body.data.nextCursor })
      .expect(200);
    expect(older.body.data.messages.map((m: { content: string }) => m.content)).toEqual(["1"]);
    expect(older.body.data.nextCursor).toBeNull();
  });

  it("refuses without a reason, and refuses everyone who isn't an admin", async () => {
    const [admin, { a, chat }] = await Promise.all([createTestUser(), pair()]);
    await makeAdmin(admin);
    await request(app)
      .post(`/api/admin/chats/${chat._id}/messages`)
      .set(authHeader(admin))
      .send({})
      .expect(422);
    await request(app)
      .post(`/api/admin/chats/${chat._id}/messages`)
      .set(authHeader(a))
      .send({ reason: "I'm in it" })
      .expect(403);
    await request(app)
      .post(`/api/admin/chats/000000000000000000000000/messages`)
      .set(authHeader(admin))
      .send({ reason: "Looking" })
      .expect(404);
    expect(await ModerationLog.countDocuments({ action: "chat_viewed" })).toBe(0);
  });
});
