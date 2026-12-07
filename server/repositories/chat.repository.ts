import type { PopulateOptions, Types } from "mongoose";
import { Chat } from "../models/chat.model.ts";
import { MESSAGE_POPULATE } from "./message.repository.ts";
import type { IChat } from "../types/index.ts";

// Members (public fields only) and the last message in the same shape as a
// fetched message, so the chat list can render previews and reply banners.
const CHAT_POPULATE: PopulateOptions[] = [
  { path: "members", select: "name avatar isOnline lastSeen" },
  { path: "lastMessage", populate: MESSAGE_POPULATE },
];

export const findDirectChat = async (userAId: string, userBId: string): Promise<IChat | null> =>
  Chat.findOne({
    type: "direct",
    members: { $all: [userAId, userBId], $size: 2 },
  })
    .lean<IChat>()
    .exec();

export const findChatById = async (chatId: string): Promise<IChat | null> =>
  Chat.findById(chatId).lean<IChat>().exec();

export const findChatByIdWithMembers = async (chatId: string): Promise<IChat | null> =>
  Chat.findById(chatId).populate(CHAT_POPULATE).lean<IChat>().exec();

export const findChatsByUserId = async (userId: string): Promise<IChat[]> =>
  Chat.find({ members: userId, isActive: true })
    .populate(CHAT_POPULATE)
    .sort({ updatedAt: -1 })
    .lean<IChat[]>()
    .exec();

export const createChat = async (data: Partial<IChat>): Promise<IChat> => {
  const chat = new Chat(data);
  return chat.save();
};

export const updateChatLastMessage = async (chatId: string, messageId: string): Promise<void> => {
  await Chat.findByIdAndUpdate(chatId, {
    lastMessage: messageId,
    updatedAt: new Date(),
  }).exec();
};

/** Ids of the active chats a user belongs to. */
export const findChatIdsByUserId = async (userId: string): Promise<string[]> => {
  const chats = await Chat.find({ members: userId, isActive: true })
    .select("_id")
    .lean<{ _id: Types.ObjectId }[]>()
    .exec();
  return chats.map((c) => c._id.toString());
};

/** Everyone who shares at least one active chat with the user (not the user). */
export const findContactIds = async (userId: string): Promise<string[]> => {
  const ids: Types.ObjectId[] = await Chat.distinct("members", {
    members: userId,
    isActive: true,
  }).exec();
  return ids.map(String).filter((id) => id !== userId);
};

/** Member ids of an active chat, or null if it doesn't exist. */
export const findChatMemberIds = async (chatId: string): Promise<string[] | null> => {
  const chat = await Chat.findOne({ _id: chatId, isActive: true })
    .select("members")
    .lean<{ members: Types.ObjectId[] }>()
    .exec();
  return chat ? chat.members.map(String) : null;
};

export const isChatMember = async (chatId: string, userId: string): Promise<boolean> => {
  const chat = await Chat.findOne({
    _id: chatId,
    members: userId,
    isActive: true,
  })
    .lean()
    .exec();
  return !!chat;
};

export const addMembersToGroup = async (
  chatId: string,
  memberIds: string[],
): Promise<IChat | null> =>
  Chat.findByIdAndUpdate(
    chatId,
    { $addToSet: { members: { $each: memberIds } } },
    { returnDocument: "after" },
  )
    .populate(CHAT_POPULATE)
    .lean<IChat>()
    .exec();

export const removeMemberFromGroup = async (
  chatId: string,
  memberId: string,
): Promise<IChat | null> =>
  Chat.findByIdAndUpdate(
    chatId,
    { $pull: { members: memberId, admins: memberId } },
    { returnDocument: "after" },
  )
    .populate(CHAT_POPULATE)
    .lean<IChat>()
    .exec();

export const updateGroupAvatar = async (chatId: string, avatarUrl: string): Promise<IChat | null> =>
  Chat.findByIdAndUpdate(chatId, { avatar: avatarUrl }, { returnDocument: "after" })
    .populate(CHAT_POPULATE)
    .lean<IChat>()
    .exec();
