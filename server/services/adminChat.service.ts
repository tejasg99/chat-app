import { Types } from "mongoose";
import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";
import { Chat } from "../models/chat.model.ts";
import { Message } from "../models/message.model.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { notExpired } from "../utils/timer.ts";
import { readableContent } from "../utils/messageBox.ts";
import { recordModeration } from "./moderationLog.service.ts";
import type { IUser } from "../types/index.ts";

/*
 * The moderators' safety valve: reading a chat whether or not anyone reported it. Admins
 * with two-step only (middlewares/admin.middleware.ts), always with a reason, and every
 * look goes in the append-only moderation log before anything is returned (S33).
 *
 * Chats that aren't end-to-end encrypted are sealed at rest (utils/messageBox.ts) and
 * opened here. End-to-end encrypted messages can't be opened by the server at all: they
 * come back marked `encrypted`, and the way to see one is a report (franking).
 */

export interface AdminChatSummary {
  _id: string;
  type: "direct" | "group";
  /** "" for encrypted groups, whose name only members can open */
  name: string;
  members: { _id: string; name: string }[];
  /** End-to-end encrypted: new messages can't be read here */
  encrypted: boolean;
  isActive: boolean;
  updatedAt: string;
}

export interface AdminMessage {
  _id: string;
  sender: { _id: string; name: string };
  type: "text" | "image" | "system" | "encrypted";
  /** Text, or the notice for "system". "" for photos, encrypted and deleted messages. */
  content: string;
  isDeleted: boolean;
  removedByAdmin: boolean;
  /** Someone deleted it for themselves; it's still in the chat for the others */
  hiddenFor: number;
  editedAt: string | null;
  createdAt: string;
}

const MAX_CHATS = 200;

export const listUserChatsForAdmin = async (
  userId: string,
  admin: IUser,
  reason: string,
): Promise<{ user: { _id: string; name: string }; chats: AdminChatSummary[] }> => {
  if (!isObjectId(userId)) throw new ApiError(404, "User not found");
  const user = await findUserById(userId);
  if (!user) throw new ApiError(404, "User not found");

  await recordModeration({
    actor: admin,
    action: "user_chats_viewed",
    targetType: "user",
    targetId: userId,
    targetLabel: user.name,
    reason,
  });

  const chats = await Chat.find({ members: new Types.ObjectId(userId) })
    .sort({ updatedAt: -1 })
    .limit(MAX_CHATS)
    .select("type name members encryptedAt isActive updatedAt")
    .populate("members", "name")
    .lean<
      {
        _id: Types.ObjectId;
        type: "direct" | "group";
        name?: string;
        members: { _id: Types.ObjectId; name: string }[];
        encryptedAt?: Date | null;
        isActive: boolean;
        updatedAt: Date;
      }[]
    >()
    .exec();

  return {
    user: { _id: userId, name: user.name },
    chats: chats.map((c) => ({
      _id: c._id.toString(),
      type: c.type,
      name: c.encryptedAt && c.type === "group" ? "" : (c.name ?? ""),
      members: c.members.map((m) => ({ _id: m._id.toString(), name: m.name })),
      encrypted: !!c.encryptedAt,
      isActive: c.isActive,
      updatedAt: c.updatedAt.toISOString(),
    })),
  };
};

export const readChatForAdmin = async (
  chatId: string,
  admin: IUser,
  reason: string,
  { cursor, limit = 50 }: { cursor?: string; limit?: number } = {},
): Promise<{ messages: AdminMessage[]; nextCursor: string | null; encrypted: boolean }> => {
  if (!isObjectId(chatId) || (cursor !== undefined && !isObjectId(cursor))) {
    throw new ApiError(404, "Chat not found");
  }
  const chat = await Chat.findById(chatId)
    .select("type name members encryptedAt")
    .populate("members", "name")
    .lean<{
      _id: Types.ObjectId;
      type: string;
      name?: string;
      members: { name: string }[];
      encryptedAt?: Date | null;
    }>()
    .exec();
  if (!chat) throw new ApiError(404, "Chat not found");

  const label =
    chat.type === "group" && chat.name && !chat.encryptedAt
      ? `Group "${chat.name}"`
      : chat.members.map((m) => m.name).join(", ");
  await recordModeration({
    actor: admin,
    action: "chat_viewed",
    targetType: "chat",
    targetId: chatId,
    targetLabel: label.slice(0, 200),
    reason,
    detail: cursor ? "Older messages" : "Newest messages",
  });

  // Everything still stored, including what people deleted for themselves; not what
  // disappeared with its timer, which is gone
  const rows = await Message.find({
    chat: chatId,
    ...notExpired(),
    ...(cursor && { _id: { $lt: new Types.ObjectId(cursor) } }),
  })
    .sort({ _id: -1 })
    .limit(limit + 1)
    .populate("sender", "name")
    .lean()
    .exec();
  const page = rows.slice(0, limit);

  return {
    encrypted: !!chat.encryptedAt,
    nextCursor: rows.length > limit ? page[page.length - 1]._id.toString() : null,
    messages: page.map((m) => {
      const sender = m.sender as unknown as { _id?: Types.ObjectId; name?: string } | null;
      return {
        _id: m._id.toString(),
        sender: { _id: sender?._id?.toString() ?? "", name: sender?.name ?? "" },
        type: m.type,
        content:
          m.isDeleted || m.type === "image" || m.type === "encrypted" ? "" : readableContent(m),
        isDeleted: !!m.isDeleted,
        removedByAdmin: !!m.removedByAdmin,
        hiddenFor: m.hiddenFor?.length ?? 0,
        editedAt: m.editedAt ? m.editedAt.toISOString() : null,
        createdAt: m.createdAt.toISOString(),
      };
    }),
  };
};
