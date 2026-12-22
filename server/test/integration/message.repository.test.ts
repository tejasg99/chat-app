import { describe, it, expect } from "vitest";
import { Types } from "mongoose";
import { Message } from "../../models/message.model.ts";
import { User } from "../../models/user.model.ts";
import {
  createMessage,
  findMessagesByChat,
  countUnreadByChat,
  softDeleteMessage,
} from "../../repositories/message.repository.ts";
import { toMessageDTO } from "../../utils/serializers.ts";
import { useTestDb } from "../helpers/db.ts";

useTestDb();

const seed = async (chat: Types.ObjectId, count: number) => {
  const sender = new Types.ObjectId();
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const m = await Message.create({ chat, sender, content: `m${i}`, type: "text" });
    ids.push(m._id.toString());
  }
  return ids;
};

const makeUser = (name: string) =>
  User.create({
    name,
    email: `${name.toLowerCase()}_${Date.now()}@example.com`,
    password: "x".repeat(8),
  });

describe("findMessagesByChat(chatId, limit, cursor)", () => {
  it("returns the newest `limit` messages first", async () => {
    const chat = new Types.ObjectId();
    const ids = await seed(chat, 5);

    const page = await findMessagesByChat(chat.toString(), 3);
    expect(page.map((m) => m._id.toString())).toEqual([ids[4], ids[3], ids[2]]);
  });

  it("pages backwards from a cursor", async () => {
    const chat = new Types.ObjectId();
    const ids = await seed(chat, 5);

    const page = await findMessagesByChat(chat.toString(), 10, ids[2]);
    expect(page.map((m) => m._id.toString())).toEqual([ids[1], ids[0]]);
  });

  it("includes deleted messages as tombstones (B12)", async () => {
    const chat = new Types.ObjectId();
    const ids = await seed(chat, 2);
    await Message.updateOne({ _id: ids[0] }, { isDeleted: true });

    const page = await findMessagesByChat(chat.toString(), 10);
    expect(page).toHaveLength(2);
    expect(page.find((m) => m._id.toString() === ids[0])?.isDeleted).toBe(true);
  });
});

describe("createMessage", () => {
  it("populates the sender and the reply target's sender, like a fetch does (B1)", async () => {
    const [ada, grace] = await Promise.all([makeUser("Ada"), makeUser("Grace")]);
    const chat = new Types.ObjectId();
    const parent = await createMessage({ chat, sender: grace._id, content: "lunch?" } as never);
    const reply = await createMessage({
      chat,
      sender: ada._id,
      content: "yes",
      replyTo: parent._id,
    } as never);

    const created = toMessageDTO(reply, { viewerId: ada._id.toString() });
    expect(created.sender.name).toBe("Ada");
    expect(created.replyTo).toMatchObject({ content: "lunch?", sender: { name: "Grace" } });

    // Same shape as the fetch path
    const [fetched] = await findMessagesByChat(chat.toString(), 1);
    expect(toMessageDTO(fetched, { viewerId: ada._id.toString() })).toEqual(created);
  });
});

describe("softDeleteMessage", () => {
  it("wipes content, reactions and image, and only works for the sender", async () => {
    const sender = new Types.ObjectId();
    const m = await Message.create({
      chat: new Types.ObjectId(),
      sender,
      content: "https://res.cloudinary.com/x/i.png",
      type: "image",
      image: { width: 4, height: 3 },
      reactions: [{ emoji: "👍", reactedBy: [sender] }],
    });

    expect(await softDeleteMessage(m._id.toString(), new Types.ObjectId().toString())).toBeNull();

    const deleted = await softDeleteMessage(m._id.toString(), sender.toString());
    expect(deleted).toMatchObject({ isDeleted: true, content: "", reactions: [] });
    expect(deleted?.image).toBeUndefined();

    // A second delete is a no-op
    expect(await softDeleteMessage(m._id.toString(), sender.toString())).toBeNull();
  });
});

describe("countUnreadByChat", () => {
  it("counts others' undeleted messages after the read mark", async () => {
    const chat = new Types.ObjectId();
    const reader = new Types.ObjectId();
    const other = new Types.ObjectId();
    const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));

    await Message.create({ chat, sender: other, content: "old", createdAt: t(1) }); // before the mark
    await Message.create({ chat, sender: other, content: "new", createdAt: t(5) });
    await Message.create({ chat, sender: reader, content: "own", createdAt: t(6) });
    await Message.create({ chat, sender: other, content: "x", isDeleted: true, createdAt: t(7) });
    await Message.create({ chat: new Types.ObjectId(), sender: other, content: "elsewhere" });

    const counts = await countUnreadByChat(reader.toString(), [
      { chatId: chat.toString(), lastReadAt: t(2) },
    ]);
    expect(counts.get(chat.toString())).toBe(1);
  });

  it("falls back to readBy for chats with no read mark yet", async () => {
    const chat = new Types.ObjectId();
    const quiet = new Types.ObjectId();
    const reader = new Types.ObjectId();
    const other = new Types.ObjectId();

    await Message.create({ chat, sender: other, content: "a" });
    await Message.create({ chat, sender: other, content: "b", readBy: [reader] });

    const counts = await countUnreadByChat(reader.toString(), [
      { chatId: chat.toString(), lastReadAt: null },
      { chatId: quiet.toString(), lastReadAt: null },
    ]);
    expect(counts.get(chat.toString())).toBe(1);
    expect(counts.has(quiet.toString())).toBe(false);
  });
});
