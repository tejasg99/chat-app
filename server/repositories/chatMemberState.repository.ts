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
