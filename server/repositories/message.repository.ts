import { Types, type PopulateOptions } from "mongoose";
import { Message } from "../models/message.model.ts";
import { notExpired } from "../utils/timer.ts";
import type { EncryptedBody, IMessage } from "../types/index.ts";
import { sealedContent } from "../utils/messageBox.ts";

/**
 * Who is reading, for the read paths that must leave out what they deleted for
 * themselves, what they cleared or joined after, and what has expired (M14).
 */
export interface MessageReader {
  viewerId: string;
  /** Nothing sent before this: when they joined a group that hides history, or cleared */
  since?: Date | null;
}

/** The messages a reader may be served, in any chat */
export const visibleTo = (reader: MessageReader, now = new Date()): Record<string, unknown> => ({
  hiddenFor: { $ne: new Types.ObjectId(reader.viewerId) },
  ...notExpired(now),
  ...(reader.since && { createdAt: { $gte: reader.since } }),
});

// ─── Populate shape shared by every read path ─────────────────────────────────
// Sender summary, plus the replied-to message with its sender's name. Every
// path that returns a message (create, fetch, chat.lastMessage) uses this so
// the client always receives the same shape.
export const MESSAGE_POPULATE: PopulateOptions[] = [
  // blockedUsers decides whether the reader gets the photo; it isn't sent (utils/serializers.ts)
  { path: "sender", select: "name avatar blockedUsers" },
  {
    path: "replyTo",
    // hiddenFor and expiresAt decide per reader whether the quote is shown; never sent
    select: "content sealed sender type isDeleted createdAt hiddenFor expiresAt encrypted clientId",
    populate: { path: "sender", select: "name" },
  },
];

/** Populates a message document (or array of them) in place and returns it. */
export const populateMessage = async <T extends IMessage | IMessage[]>(message: T): Promise<T> => {
  await Message.populate(message, MESSAGE_POPULATE);
  return message;
};

/**
 * Text messages are saved sealed (utils/messageBox.ts): the database never holds what
 * someone wrote in the open. Photos ("Photo"), system notices and encrypted chats aren't.
 */
const sealIfText = (data: Partial<IMessage>): Partial<IMessage> =>
  (data.type ?? "text") === "text" && typeof data.content === "string"
    ? { ...data, ...sealedContent(data.content.trim()) }
    : data;

export const createMessage = async (data: Partial<IMessage>): Promise<IMessage> => {
  const saved = await new Message(sealIfText(data)).save();
  return populateMessage(saved);
};

/** A message, unless its disappearing timer has run out (then it's as good as gone). */
export const findMessageById = async (messageId: string): Promise<IMessage | null> =>
  Message.findOne({ _id: messageId, ...notExpired() })
    .lean<IMessage>()
    .exec();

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
  /** Nothing older than this, for people who joined later or cleared the chat */
  since?: Date | null,
  /** Leaves out what this person deleted for themselves */
  viewerId?: string,
): Promise<IMessage[]> => {
  const filter: Record<string, unknown> = {
    chat: chatId,
    ...notExpired(),
    ...(since && { createdAt: { $gte: since } }),
    ...(viewerId && { hiddenFor: { $ne: new Types.ObjectId(viewerId) } }),
  };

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
export const countMessagesByChat = async (
  chatId: string,
  since?: Date | null,
  viewerId?: string,
): Promise<number> =>
  Message.countDocuments({
    chat: chatId,
    ...notExpired(),
    ...(since && { createdAt: { $gte: since } }),
    ...(viewerId && { hiddenFor: { $ne: new Types.ObjectId(viewerId) } }),
  }).exec();

/** The newest message in a chat that this reader may see, populated, or null. */
export const findLatestVisible = async (
  chatId: string,
  reader: MessageReader,
): Promise<IMessage | null> =>
  Message.findOne({ chat: chatId, ...visibleTo(reader) })
    .sort({ _id: -1 })
    .populate(MESSAGE_POPULATE)
    .lean<IMessage>()
    .exec();

/**
 * Marks a message deleted and wipes what it said, and the edit history with it.
 * `senderId`: only if it's theirs (null when a group admin removes it). Null if
 * that doesn't apply or it's deleted already.
 */
export const softDeleteMessage = async (
  messageId: string,
  senderId: string | null,
  { byAdmin = false }: { byAdmin?: boolean } = {},
): Promise<IMessage | null> =>
  Message.findOneAndUpdate(
    {
      _id: messageId,
      ...(senderId && { sender: senderId }),
      isDeleted: false,
      type: { $ne: "system" },
    },
    {
      $set: {
        isDeleted: true,
        content: "",
        reactions: [],
        ...(byAdmin && { removedByAdmin: true }),
      },
      $unset: { image: 1, encrypted: 1, editedAt: 1, sealed: 1 },
    },
    // content is required on create; a tombstone is the one place it may be empty
    { returnDocument: "after", runValidators: false },
  )
    .populate(MESSAGE_POPULATE)
    .lean<IMessage>()
    .exec();

/** Replaces the text of the sender's own text message. Null if that doesn't apply. */
export const editMessageContent = async (
  messageId: string,
  userId: string,
  content: string,
): Promise<IMessage | null> =>
  Message.findOneAndUpdate(
    { _id: messageId, sender: userId, type: "text", isDeleted: false },
    { $set: { ...sealedContent(content.trim()), editedAt: new Date() } },
    { returnDocument: "after", runValidators: true },
  )
    .populate(MESSAGE_POPULATE)
    .lean<IMessage>()
    .exec();

/** The same for an encrypted text message. Photos can't be edited. */
export const editEncryptedMessage = async (
  messageId: string,
  userId: string,
  encrypted: EncryptedBody,
): Promise<IMessage | null> =>
  Message.findOneAndUpdate(
    {
      _id: messageId,
      sender: userId,
      type: "encrypted",
      image: { $exists: false },
      isDeleted: false,
    },
    { $set: { encrypted, editedAt: new Date() } },
    { returnDocument: "after" },
  )
    .populate(MESSAGE_POPULATE)
    .lean<IMessage>()
    .exec();

export const findMessageByClientId = async (
  senderId: string,
  clientId: string,
): Promise<IMessage | null> =>
  // $eq: whatever arrives is compared as a value, never read as a query
  Message.findOne({ sender: senderId, clientId: { $eq: clientId } })
    .populate(MESSAGE_POPULATE)
    .lean<IMessage>()
    .exec();

/** The most recent message in a chat (deleted or not), or null if there are none. */
/** Hides messages of the chat from one person. Returns the ids that are hidden now. */
export const hideMessagesFor = async (
  chatId: string,
  messageIds: string[],
  userId: string,
): Promise<string[]> => {
  const filter = { _id: { $in: messageIds }, chat: chatId };
  await Message.updateMany(filter, { $addToSet: { hiddenFor: userId } }, { timestamps: false });
  const found = await Message.find(filter).select("_id").lean<{ _id: Types.ObjectId }[]>().exec();
  return found.map((m) => m._id.toString());
};

/** The chat each message is in, for those that exist */
export const findMessagesForDeletion = async (messageIds: string[]): Promise<IMessage[]> =>
  Message.find({ _id: { $in: messageIds }, ...notExpired() })
    .select("chat sender type isDeleted image createdAt")
    .lean<IMessage[]>()
    .exec();

export const findNewestMessage = async (
  chatId: string,
): Promise<Pick<IMessage, "_id" | "createdAt"> | null> =>
  Message.findOne({ chat: chatId })
    .sort({ _id: -1 })
    .select("_id createdAt")
    .lean<Pick<IMessage, "_id" | "createdAt">>()
    .exec();

/**
 * Unread messages per chat for one user: messages from others, not deleted
 * and not system notices, sent after the user's read mark. Chats with no read mark yet (older data)
 * fall back to the per-message `readBy` list.
 */
export const countUnreadByChat = async (
  userId: string,
  chats: { chatId: string; lastReadAt: Date | null }[],
): Promise<Map<string, number>> => {
  const counts = new Map<string, number>();
  if (chats.length === 0) return counts;

  const user = new Types.ObjectId(userId);
  const branches = chats.map(({ chatId, lastReadAt }) =>
    lastReadAt
      ? { chat: new Types.ObjectId(chatId), createdAt: { $gt: lastReadAt } }
      : { chat: new Types.ObjectId(chatId), readBy: { $ne: user } },
  );

  const rows = await Message.aggregate<{ _id: Types.ObjectId; count: number }>([
    // System messages (group changes) never count as unread
    {
      $match: {
        $or: branches,
        sender: { $ne: user },
        isDeleted: false,
        type: { $ne: "system" },
        // Nor what they deleted for themselves, or what has disappeared
        hiddenFor: { $ne: user },
        ...notExpired(),
      },
    },
    { $group: { _id: "$chat", count: { $sum: 1 } } },
  ]).exec();

  for (const row of rows) counts.set(row._id.toString(), row.count);
  return counts;
};
