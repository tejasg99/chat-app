import type { PopulateOptions, Types } from "mongoose";
import { Chat, directKeyFor } from "../models/chat.model.ts";
import { MESSAGE_POPULATE } from "./message.repository.ts";
import type { AvatarImage, IChat } from "../types/index.ts";

// Members (public fields only) and the last message in the same shape as a
// fetched message, so the chat list can render previews and reply banners.
const CHAT_POPULATE: PopulateOptions[] = [
  { path: "members", select: "name avatar isOnline lastSeen deletedAt" },
  { path: "lastMessage", populate: MESSAGE_POPULATE },
];

export const findDirectChat = async (userAId: string, userBId: string): Promise<IChat | null> =>
  (await Chat.findOne({ directKey: directKeyFor(userAId, userBId) })
    .lean<IChat>()
    .exec()) ??
  // DMs created before directKey existed and not yet backfilled
  Chat.findOne({
    type: "direct",
    directKey: { $exists: false },
    members: { $all: [userAId, userBId], $size: 2 },
  })
    .lean<IChat>()
    .exec();

/**
 * Creates the direct chat between two people, or returns the one that
 * already exists. Two concurrent calls for the same pair both get the same
 * chat: the loser of the race hits the unique directKey index and re-reads.
 */
export const createDirectChatOnce = async (
  data: Omit<Partial<IChat>, "members"> & { members: string[] },
): Promise<{ chat: IChat; created: boolean }> => {
  const [a, b] = data.members.map(String);
  try {
    const chat = await createChat({
      ...data,
      directKey: directKeyFor(a, b),
    } as unknown as Partial<IChat>);
    return { chat, created: true };
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) throw err;
    const existing = await findDirectChat(a, b);
    if (!existing) throw err;
    return { chat: existing, created: false };
  }
};

export const findChatById = async (chatId: string): Promise<IChat | null> =>
  Chat.findById(chatId).lean<IChat>().exec();

export const findChatByIdWithMembers = async (chatId: string): Promise<IChat | null> =>
  Chat.findById(chatId).populate(CHAT_POPULATE).lean<IChat>().exec();

/** Chat fields the chat list renders; internal ones (directKey) stay home. */
const CHAT_LIST_FIELDS =
  "type name avatar members admins lastMessage createdBy isActive createdAt updatedAt";

/**
 * A user's active chats, newest activity first. Uses the
 * { members, isActive, updatedAt } index. With `limit`, returns one page;
 * pass the last chat's updatedAt as `before` for the next one.
 */
export const findChatsByUserId = async (
  userId: string,
  { limit, before }: { limit?: number; before?: Date } = {},
): Promise<IChat[]> => {
  const query = Chat.find({
    members: userId,
    isActive: true,
    ...(before && { updatedAt: { $lt: before } }),
  })
    .select(CHAT_LIST_FIELDS)
    .populate(CHAT_POPULATE)
    .sort({ updatedAt: -1, _id: -1 });
  if (limit) query.limit(limit);
  return query.lean<IChat[]>().exec();
};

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

/** Type and member ids of an active chat, or null if it doesn't exist. */
export const findChatAccess = async (
  chatId: string,
): Promise<{ type: IChat["type"]; members: string[] } | null> => {
  const chat = await Chat.findOne({ _id: chatId, isActive: true })
    .select("type members")
    .lean<{ type: IChat["type"]; members: Types.ObjectId[] }>()
    .exec();
  return chat ? { type: chat.type, members: chat.members.map(String) } : null;
};

/** Active group chats a user belongs to. */
export const findGroupIdsByUserId = async (userId: string): Promise<string[]> => {
  const chats = await Chat.find({ members: userId, type: "group", isActive: true })
    .select("_id")
    .lean<{ _id: Types.ObjectId }[]>()
    .exec();
  return chats.map((c) => c._id.toString());
};

/** Everyone the user has ever had a direct chat with, active or not. */
export const findDirectPartnerIds = async (userId: string): Promise<string[]> => {
  const ids: Types.ObjectId[] = await Chat.distinct("members", {
    members: userId,
    type: "direct",
  }).exec();
  return ids.map(String).filter((id) => id !== userId);
};

/** Active direct chats a user belongs to, populated like the chat list. */
export const findDirectChatsByUserId = async (userId: string): Promise<IChat[]> =>
  Chat.find({ members: userId, type: "direct", isActive: true })
    .populate(CHAT_POPULATE)
    .lean<IChat[]>()
    .exec();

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

/** Returns the chat as it was before, like replaceUserAvatar (user.repository.ts). */
export const replaceGroupAvatar = async (
  chatId: string,
  image: AvatarImage,
): Promise<IChat | null> =>
  Chat.findByIdAndUpdate(
    chatId,
    { avatar: image.url, avatarPublicId: image.publicId },
    { returnDocument: "before" },
  )
    .lean<IChat>()
    .exec();

const updateGroup = async (
  chatId: string,
  update: Record<string, unknown>,
): Promise<IChat | null> =>
  Chat.findByIdAndUpdate(chatId, update, { returnDocument: "after", runValidators: true })
    .populate(CHAT_POPULATE)
    .lean<IChat>()
    .exec();

export const renameGroup = async (chatId: string, name: string): Promise<IChat | null> =>
  updateGroup(chatId, { name });

export const addGroupAdmin = async (chatId: string, memberId: string): Promise<IChat | null> =>
  updateGroup(chatId, { $addToSet: { admins: memberId } });

export const removeGroupAdmin = async (chatId: string, memberId: string): Promise<IChat | null> =>
  updateGroup(chatId, { $pull: { admins: memberId } });

/** An empty group is closed rather than deleted, so its history stays intact. */
export const deactivateChat = async (chatId: string): Promise<void> => {
  await Chat.updateOne({ _id: chatId }, { isActive: false }).exec();
};
