import mongoose, { Schema } from "mongoose";
import type { IChatMemberState } from "../types/index.ts";

/*
 * One document per (chat, member): how far that member has read and how far
 * messages have reached one of their devices. Unread counts and read receipts
 * both come from here, so reading a chat is one small write instead of
 * touching every message.
 *
 * Kept out of the chat document on purpose: the chat list is ordered by
 * chat.updatedAt, and reading must not reorder it.
 */
const chatMemberStateSchema = new Schema<IChatMemberState>(
  {
    chat: { type: Schema.Types.ObjectId, ref: "Chat", required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    // null = never recorded (chats from before read state existed)
    lastReadAt: { type: Date, default: null },
    lastDeliveredAt: { type: Date, default: null },
    // Set for people who join a group that hides its history from newcomers
    historyFrom: { type: Date, default: undefined },
    // "Clear chat": nothing sent before this is served to the member again
    clearedAt: { type: Date, default: undefined },
    // "Delete chat": out of the member's chat list until the next message (also clears)
    hiddenAt: { type: Date, default: undefined },
  },
  { versionKey: false },
);

chatMemberStateSchema.index({ chat: 1, user: 1 }, { unique: true });
chatMemberStateSchema.index({ user: 1 });

export const ChatMemberState = mongoose.model<IChatMemberState>(
  "ChatMemberState",
  chatMemberStateSchema,
);
