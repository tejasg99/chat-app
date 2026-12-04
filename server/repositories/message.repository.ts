import { Types, type PopulateOptions } from "mongoose";
import { Message } from "../models/message.model.ts";
import type { IMessage } from "../types/index.ts";

// ─── Populate shape shared by every read path ─────────────────────────────────
// Sender summary, plus the replied-to message with its sender's name. Every
// path that returns a message (create, fetch, chat.lastMessage) uses this so
// the client always receives the same shape.
export const MESSAGE_POPULATE: PopulateOptions[] = [
  { path: "sender", select: "name avatar" },
  {
    path: "replyTo",
    select: "content sender type isDeleted",
    populate: { path: "sender", select: "name" },
  },
];

/** Populates a message document (or array of them) in place and returns it. */
export const populateMessage = async <T extends IMessage | IMessage[]>(message: T): Promise<T> => {
  await Message.populate(message, MESSAGE_POPULATE);
  return message;
};

export const createMessage = async (data: Partial<IMessage>): Promise<IMessage> => {
  const saved = await new Message(data).save();
  return populateMessage(saved);
};

export const findMessageById = async (messageId: string): Promise<IMessage | null> =>
  Message.findById(messageId).lean<IMessage>().exec();

// ─── Cursor-based paginated fetch ─────────────────────────────────────────────
// How it works:
//   1. First load  → no cursor, fetch the N most recent messages
//   2. Scroll up   → cursor = _id of the oldest message in current view
//                    fetch N messages older than that cursor
//   3. New message → appended in real time via Socket.io, no refetch needed
//
// Deleted messages are included as tombstones (content is cleared by the
// serializer) so history looks the same on reload as it did live.
//
// We always return messages sorted newest-first from DB.
// The client reverses the array to render oldest-at-top.
export const findMessagesByChat = async (
  chatId: string,
  limit: number,
  cursor?: string,
): Promise<IMessage[]> => {
  const filter: Record<string, unknown> = { chat: chatId };

  if (cursor) {
    // ObjectIds sort by creation time, so _id < cursor means "older than"
    filter._id = { $lt: new Types.ObjectId(cursor) };
  }

  return Message.find(filter)
    .populate(MESSAGE_POPULATE)
    .sort({ _id: -1 }) // Newest first — client reverses for display
    .limit(limit)
    .lean<IMessage[]>()
    .exec();
};

// ─── Count total messages in a chat (for initial load metadata) ───────────────
export const countMessagesByChat = async (chatId: string): Promise<number> =>
  Message.countDocuments({ chat: chatId }).exec();

/** Marks a message deleted and wipes what it said. Returns null if not the sender's. */
export const softDeleteMessage = async (
  messageId: string,
  userId: string,
): Promise<IMessage | null> =>
  Message.findOneAndUpdate(
    { _id: messageId, sender: userId, isDeleted: false },
    { $set: { isDeleted: true, content: "", reactions: [] }, $unset: { image: 1 } },
    // content is required on create; a tombstone is the one place it may be empty
    { returnDocument: "after", runValidators: false },
  )
    .populate(MESSAGE_POPULATE)
    .lean<IMessage>()
    .exec();

/**
 * Adds `userId` to `readBy` on every message in the chat they haven't read
 * (excluding their own and deleted ones). Returns the ids that changed so
 * clients can update exactly those messages.
 */
export const markMessagesAsRead = async (chatId: string, userId: string): Promise<string[]> => {
  const filter = {
    chat: chatId,
    readBy: { $ne: userId },
    sender: { $ne: userId },
    isDeleted: false,
  };

  const unread = await Message.find(filter).select("_id").lean<{ _id: Types.ObjectId }[]>().exec();
  if (unread.length === 0) return [];

  const ids = unread.map((m) => m._id);
  // Re-apply the filter so a concurrent read can't make us report stale ids
  await Message.updateMany(
    { ...filter, _id: { $in: ids } },
    { $addToSet: { readBy: userId } },
  ).exec();

  return ids.map((objectId) => objectId.toString());
};
