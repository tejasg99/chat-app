import { ApiError } from "../utils/ApiError.ts";
import {
  findDirectChat,
  findChatById,
  findChatByIdWithMembers,
  findChatsByUserId,
  createChat,
  isChatMember,
  addMembersToGroup,
  removeMemberFromGroup,
  updateGroupAvatar,
} from "../repositories/chat.repository.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import {
  deleteMemberState,
  findStatesForChats,
  initMemberStates,
} from "../repositories/chatMemberState.repository.ts";
import { countUnreadByChat } from "../repositories/message.repository.ts";
import { joinChatRoom, leaveChatRoom, toChat, toUsers } from "../sockets/realtime.ts";
import { toChatDTO } from "../utils/serializers.ts";
import { Types } from "mongoose";
import type {
  ChatDTO,
  IChat,
  IChatMemberState,
  CreateDirectChatInput,
  CreateGroupChatInput,
} from "../types/index.ts";

const memberIdsOf = (chat: IChat): string[] =>
  chat.members.map((m) => String((m as unknown as { _id?: unknown })._id ?? m));

const groupStatesByChat = (states: IChatMemberState[]): Map<string, IChatMemberState[]> => {
  const byChat = new Map<string, IChatMemberState[]>();
  for (const state of states) {
    const key = state.chat.toString();
    byChat.set(key, [...(byChat.get(key) ?? []), state]);
  }
  return byChat;
};

/** Chats as `userId` sees them: with every member's read state and their own unread count. */
const toChatDTOsFor = async (userId: string, chats: IChat[]): Promise<ChatDTO[]> => {
  const chatIds = chats.map((c) => c._id.toString());
  const byChat = groupStatesByChat(await findStatesForChats(chatIds));

  const counts = await countUnreadByChat(
    userId,
    chatIds.map((chatId) => ({
      chatId,
      lastReadAt: byChat.get(chatId)?.find((s) => s.user.toString() === userId)?.lastReadAt ?? null,
    })),
  );

  return chats.map((chat) => {
    const chatId = chat._id.toString();
    return toChatDTO(chat, {
      readStates: byChat.get(chatId) ?? [],
      unreadCount: counts.get(chatId) ?? 0,
    });
  });
};

/** A chat without per-user fields, for broadcasting to many members. */
const toSharedChatDTO = async (chat: IChat): Promise<ChatDTO> =>
  toChatDTO(chat, { readStates: await findStatesForChats([chat._id.toString()]) });

/**
 * Brings a brand-new chat to life for its members: everything counts as read,
 * their sockets join the room, and each of their tabs gets `chat:new`.
 */
const announceNewChat = async (chat: IChat): Promise<ChatDTO> => {
  const chatId = chat._id.toString();
  const members = memberIdsOf(chat);
  await initMemberStates(chatId, members, new Date());

  const dto = { ...(await toSharedChatDTO(chat)), unreadCount: 0 };
  joinChatRoom(members, chatId);
  toUsers(members).emit("chat:new", dto);
  return dto;
};

// ─── Create or fetch a direct (1:1) chat ─────────────────────────────────────

export const getOrCreateDirectChatService = async (
  input: CreateDirectChatInput,
): Promise<{ chat: ChatDTO; isNew: boolean }> => {
  const { currentUserId, targetUserId } = input;

  if (currentUserId === targetUserId) {
    throw new ApiError(400, "Cannot create a chat with yourself");
  }

  if (!Types.ObjectId.isValid(targetUserId)) throw new ApiError(404, "Target user not found");
  const targetUser = await findUserById(targetUserId);
  if (!targetUser) throw new ApiError(404, "Target user not found");

  // Return existing chat if one already exists
  const existing = await findDirectChat(currentUserId, targetUserId);
  if (existing) {
    const populated = await findChatByIdWithMembers(existing._id.toString());
    const [dto] = await toChatDTOsFor(currentUserId, [populated!]);
    return { chat: dto, isNew: false };
  }

  const chat = await createChat({
    type: "direct",
    members: [currentUserId as unknown, targetUserId as unknown] as never,
    admins: [],
    createdBy: currentUserId as unknown as never,
  });

  const populated = await findChatByIdWithMembers(chat._id.toString());
  return { chat: await announceNewChat(populated!), isNew: true };
};

// ─── Create a group chat ──────────────────────────────────────────────────────

export const createGroupChatService = async (input: CreateGroupChatInput): Promise<ChatDTO> => {
  const { name, members, createdBy, avatar } = input;

  // Ensure creator is always in the members list
  const uniqueMembers = [...new Set([createdBy, ...members])];

  if (uniqueMembers.length < 3) {
    throw new ApiError(400, "A group chat requires at least 3 members including you");
  }
  if (!uniqueMembers.every((id) => Types.ObjectId.isValid(id))) {
    throw new ApiError(400, "Invalid member id");
  }

  const chat = await createChat({
    type: "group",
    name,
    avatar,
    members: uniqueMembers as unknown as never,
    admins: [createdBy as unknown as never],
    createdBy: createdBy as unknown as never,
  });

  const populated = await findChatByIdWithMembers(chat._id.toString());
  return announceNewChat(populated!);
};

// ─── Get all chats for the current user ──────────────────────────────────────

export const getUserChatsService = async (userId: string): Promise<ChatDTO[]> =>
  toChatDTOsFor(userId, await findChatsByUserId(userId));

// ─── Get a single chat (must be a member) ────────────────────────────────────

export const getChatByIdService = async (chatId: string, userId: string): Promise<ChatDTO> => {
  if (!Types.ObjectId.isValid(chatId)) throw new ApiError(404, "Chat not found");
  const isMember = await isChatMember(chatId, userId);
  if (!isMember) throw new ApiError(403, "You are not a member of this chat");

  const chat = await findChatByIdWithMembers(chatId);
  if (!chat) throw new ApiError(404, "Chat not found");

  const [dto] = await toChatDTOsFor(userId, [chat]);
  return dto;
};

// ─── Add members to a group chat ─────────────────────────────────────────────

export const addMembersService = async (
  chatId: string,
  requesterId: string,
  memberIds: string[],
): Promise<ChatDTO> => {
  if (!Types.ObjectId.isValid(chatId)) throw new ApiError(404, "Chat not found");
  if (!memberIds.every((id) => typeof id === "string" && Types.ObjectId.isValid(id))) {
    throw new ApiError(400, "Invalid member id");
  }
  const chat = await findChatById(chatId);
  if (!chat) throw new ApiError(404, "Chat not found");
  if (chat.type !== "group") throw new ApiError(400, "Cannot add members to a direct chat");

  const isAdmin = chat.admins.some((id) => id.toString() === requesterId);
  if (!isAdmin) throw new ApiError(403, "Only admins can add members");

  const existing = new Set(chat.members.map(String));
  const added = [...new Set(memberIds)].filter((id) => !existing.has(id));

  const updated = await addMembersToGroup(chatId, added);
  await initMemberStates(chatId, added, new Date());
  const dto = await toSharedChatDTO(updated!);

  // Existing members see the new member list; new members get the whole chat
  toChat(chatId).emit("chat:updated", dto);
  joinChatRoom(added, chatId);
  toUsers(added).emit("chat:new", { ...dto, unreadCount: 0 });
  return dto;
};

// ─── Remove a member from a group chat ───────────────────────────────────────

export const removeMemberService = async (
  chatId: string,
  requesterId: string,
  memberId: string,
): Promise<ChatDTO> => {
  if (!Types.ObjectId.isValid(chatId)) throw new ApiError(404, "Chat not found");
  const chat = await findChatById(chatId);
  if (!chat) throw new ApiError(404, "Chat not found");
  if (chat.type !== "group") throw new ApiError(400, "Cannot remove members from a direct chat");

  if (!Types.ObjectId.isValid(memberId)) throw new ApiError(400, "Invalid member id");
  const isAdmin = chat.admins.some((id) => id.toString() === requesterId);
  const isSelf = requesterId === memberId;

  if (!isAdmin && !isSelf) {
    throw new ApiError(403, "Only admins can remove other members");
  }

  const updated = await removeMemberFromGroup(chatId, memberId);
  await deleteMemberState(chatId, memberId);

  // Cut the removed member's sockets off before telling the rest
  leaveChatRoom([memberId], chatId);
  toUsers([memberId]).emit("chat:removed", { chatId });

  const dto = await toSharedChatDTO(updated!);
  toChat(chatId).emit("chat:updated", dto);
  return dto;
};

// ─── Update group avatar ──────────────────────────────────────────────────────
// Guards:
//   - Chat must exist and be a group (no avatars for direct chats)
//   - Only admins can change the group avatar
export const updateGroupAvatarService = async (
  chatId: string,
  requesterId: string,
  avatarUrl: string,
): Promise<ChatDTO> => {
  const chat = await findChatById(chatId);
  if (!chat) throw new ApiError(404, "Chat not found");

  if (chat.type !== "group") {
    throw new ApiError(400, "Cannot set an avatar on a direct chat");
  }

  const isAdmin = chat.admins.some((id) => id.toString() === requesterId);
  if (!isAdmin) {
    throw new ApiError(403, "Only admins can update the group avatar");
  }

  const updated = await updateGroupAvatar(chatId, avatarUrl);
  const dto = await toSharedChatDTO(updated!);
  toChat(chatId).emit("chat:updated", dto);
  return dto;
};
