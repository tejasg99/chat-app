import { describe, it, expect } from "vitest";
import { Types } from "mongoose";
import { Message } from "../../models/message.model.ts";
import { User } from "../../models/user.model.ts";
import {
  createMessage,
  findMessagesByChat,
  markMessagesAsRead,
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

    const created = toMessageDTO(reply);
    expect(created.sender.name).toBe("Ada");
    expect(created.replyTo).toMatchObject({ content: "lunch?", sender: { name: "Grace" } });

    // Same shape as the fetch path
    const [fetched] = await findMessagesByChat(chat.toString(), 1);
    expect(toMessageDTO(fetched)).toEqual(created);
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

describe("markMessagesAsRead", () => {
  it("marks only others' unread, undeleted messages and returns their ids (B4)", async () => {
    const chat = new Types.ObjectId();
    const reader = new Types.ObjectId();
    const other = new Types.ObjectId();

    const unread = await Message.create({ chat, sender: other, content: "a" });
    await Message.create({ chat, sender: other, content: "b", readBy: [reader] }); // already read
    await Message.create({ chat, sender: reader, content: "c" }); // own message
    await Message.create({ chat, sender: other, content: "d", isDeleted: true }); // deleted
    await Message.create({ chat: new Types.ObjectId(), sender: other, content: "e" }); // other chat

    const ids = await markMessagesAsRead(chat.toString(), reader.toString());
    expect(ids).toEqual([unread._id.toString()]);

    const after = await Message.findById(unread._id).lean();
    expect(after?.readBy.map(String)).toContain(reader.toString());

    // Nothing left to mark
    expect(await markMessagesAsRead(chat.toString(), reader.toString())).toEqual([]);
  });
});
