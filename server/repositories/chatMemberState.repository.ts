import { Types } from "mongoose";
import { ChatMemberState } from "../models/chatMemberState.model.ts";
import type { IChatMemberState } from "../types/index.ts";

const oid = (value: string) => new Types.ObjectId(value);

/**
 * Starts (or restarts) members' state in a chat as fully read at `at`.
 * Used when a chat is created or people are added, so existing history
 * doesn't show up as unread. With `historyFrom`, they don't see anything older
 * than that; without, whatever limit they had before is lifted.
 */
export const initMemberStates = async (
  chatId: string,
  userIds: string[],
  at: Date,
  historyFrom?: Date,
): Promise<void> => {
  if (userIds.length === 0) return;
  await ChatMemberState.bulkWrite(
    userIds.map((userId) => ({
      updateOne: {
        filter: { chat: oid(chatId), user: oid(userId) },
        update: {
          $set: { lastReadAt: at, lastDeliveredAt: at, ...(historyFrom && { historyFrom }) },
          ...(!historyFrom && { $unset: { historyFrom: 1 } }),
        },
        upsert: true,
      },
    })),
  );
};

/**
 * Moves a member's read mark forward to `at` (never backwards). Reading
 * implies delivery, so the delivered mark moves too. Returns the new state.
 */
export const markReadUpTo = async (
  chatId: string,
  userId: string,
  at: Date,
): Promise<IChatMemberState> =>
  ChatMemberState.findOneAndUpdate(
    { chat: oid(chatId), user: oid(userId) },
    { $max: { lastReadAt: at, lastDeliveredAt: at } },
    { upsert: true, returnDocument: "after" },
  )
    .lean<IChatMemberState>()
    .exec() as Promise<IChatMemberState>;

/** Moves the delivered mark forward to `at` for each (chat, user) pair. */
export const markDeliveredUpTo = async (
  pairs: { chatId: string; userId: string }[],
  at: Date,
): Promise<void> => {
  if (pairs.length === 0) return;
  await ChatMemberState.bulkWrite(
    pairs.map(({ chatId, userId }) => ({
      updateOne: {
        filter: { chat: oid(chatId), user: oid(userId) },
        update: { $max: { lastDeliveredAt: at } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
};

export const findStatesForChats = async (chatIds: string[]): Promise<IChatMemberState[]> =>
  chatIds.length === 0
    ? []
    : ChatMemberState.find({ chat: { $in: chatIds.map(oid) } })
        .lean<IChatMemberState[]>()
        .exec();

export const deleteMemberState = async (chatId: string, userId: string): Promise<void> => {
  await ChatMemberState.deleteOne({ chat: oid(chatId), user: oid(userId) }).exec();
};

// ─── Clear and delete chat (M14) ──────────────────────────────────────────────

/**
 * Clears the chat for one member at `at`: nothing older is served to them again, and
 * all of it counts as read. With `hide`, the chat also leaves their list until a newer
 * message arrives. Of two clears, the later one wins.
 */
export const clearChatFor = async (
  chatId: string,
  userId: string,
  at: Date,
  { hide = false }: { hide?: boolean } = {},
): Promise<void> => {
  await ChatMemberState.updateOne(
    { chat: oid(chatId), user: oid(userId) },
    {
      $max: { clearedAt: at, lastReadAt: at, lastDeliveredAt: at },
      ...(hide && { $set: { hiddenAt: at } }),
    },
    { upsert: true },
  ).exec();
};

/** Ids of the chats this user deleted and that haven't had a message since. */
export const findHiddenChatIds = async (userId: string): Promise<string[]> => {
  const states = await ChatMemberState.find({ user: oid(userId), hiddenAt: { $exists: true } })
    .select("chat")
    .lean<{ chat: Types.ObjectId }[]>()
    .exec();
  return states.map((s) => s.chat.toString());
};

/**
 * A new message brings a deleted chat back. Returns who had it hidden, so they can be
 * told about the chat again; `userId` limits it to one person (they opened it).
 */
export const unhideChat = async (chatId: string, userId?: string): Promise<string[]> => {
  const filter = {
    chat: oid(chatId),
    hiddenAt: { $exists: true },
    ...(userId && { user: oid(userId) }),
  };
  const hidden = await ChatMemberState.find(filter)
    .select("user")
    .lean<{ user: Types.ObjectId }[]>()
    .exec();
  if (hidden.length === 0) return [];
  await ChatMemberState.updateMany(filter, { $unset: { hiddenAt: 1 } }).exec();
  return hidden.map((s) => s.user.toString());
};
