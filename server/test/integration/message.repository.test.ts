import { describe, it, expect } from "vitest";
import { Types } from "mongoose";
import { Message } from "../../models/message.model.ts";
import { findMessagesByChat } from "../../repositories/message.repository.ts";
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
});
