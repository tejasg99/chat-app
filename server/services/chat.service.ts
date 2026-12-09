import { ApiError } from "../utils/ApiError.ts";

/** Most people a group can hold, creator included */
export const MAX_GROUP_MEMBERS = 50;
import {
  findDirectChat,
  findChatById,
  findChatByIdWithMembers,
  findChatsByUserId,
  createChat,
  createDirectChatOnce,
  isChatMember,
  addMembersToGroup,
  removeMemberFromGroup,
  updateGroupAvatar,
  renameGroup,
  addGroupAdmin,
  removeGroupAdmin,
  deactivateChat,
} from "../repositories/chat.repository.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { findUserGates, findUserNames } from "../repositories/user.repository.ts";
import { assertCanAddToGroup, pairBlockState } from "./block.service.ts";
import { postSystemMessage, type SystemPerson } from "./message.service.ts";
import {
  deleteMemberState,
  findStatesForChats,
  initMemberStates,
} from "../repositories/chatMemberState.repository.ts";
import { countUnreadByChat } from "../repositories/message.repository.ts";
import { joinChatRoom, leaveChatRoom, toChat, toUsers } from "../sockets/realtime.ts";
import { toChatDTO } from "../utils/serializers.ts";
import { discardOwnedImage } from "./upload.service.ts";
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

  const [counts, blockedBy] = await Promise.all([
    countUnreadByChat(
      userId,
      chatIds.map((chatId) => ({
        chatId,
        lastReadAt:
          byChat.get(chatId)?.find((s) => s.user.toString() === userId)?.lastReadAt ?? null,
      })),
    ),
    usersBlocking(userId, chats),
  ]);

  return chats.map((chat) => {
    const chatId = chat._id.toString();
    const other =
      chat.type === "direct" ? memberIdsOf(chat).find((id) => id !== userId) : undefined;
    return toChatDTO(chat, {
      readStates: byChat.get(chatId) ?? [],
      unreadCount: counts.get(chatId) ?? 0,
      ...(other && { blockedByOther: blockedBy.has(other) }),
    });
  });
};

/** The people in `userId`'s direct chats who have blocked them. */
const usersBlocking = async (userId: string, chats: IChat[]): Promise<Set<string>> => {
  const others = chats
    .filter((c) => c.type === "direct")
    .map((c) => memberIdsOf(c).find((id) => id !== userId))
    .filter((id): id is string => !!id);
  if (others.length === 0) return new Set();
  const gates = await findUserGates(others);
  return new Set(
    gates
      .filter((u) => (u.blockedUsers ?? []).some((id) => id.toString() === userId))
      .map((u) => u._id.toString()),
  );
};

/** One chat as `userId` sees it (per-user fields included). */
export const chatDTOFor = async (userId: string, chat: IChat): Promise<ChatDTO> =>
  (await toChatDTOsFor(userId, [chat]))[0];

/** Names for system messages, in the order given. */
const people = async (ids: string[]): Promise<SystemPerson[]> => {
  const names = await findUserNames(ids);
  return ids.map((id) => ({ id, name: names.get(id) ?? "Someone" }));
};

const isAdminOf = (chat: IChat, userId: string): boolean =>
  chat.admins.some((id) => id.toString() === userId);

/** Loads a group chat (404 / 400 otherwise). */
const requireGroup = async (chatId: string): Promise<IChat> => {
  if (!Types.ObjectId.isValid(chatId)) throw new ApiError(404, "Chat not found");
  const chat = await findChatById(chatId);
  if (!chat || !chat.isActive) throw new ApiError(404, "Chat not found");
  if (chat.type !== "group") throw new ApiError(400, "This only works in group chats");
  return chat;
};

/** Loads a group chat the requester is an admin of. */
const requireGroupAdmin = async (
  chatId: string,
  requesterId: string,
  action: string,
): Promise<IChat> => {
  const chat = await requireGroup(chatId);
  if (!memberIdsOf(chat).includes(requesterId)) {
    throw new ApiError(403, "You are not a member of this chat");
  }
  if (!isAdminOf(chat, requesterId)) throw new ApiError(403, `Only admins can ${action}`);
  return chat;
};

const broadcastUpdate = async (chat: IChat): Promise<ChatDTO> => {
  const dto = await toSharedChatDTO(chat);
  toChat(chat._id.toString()).emit("chat:updated", dto);
  return dto;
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
// An existing chat is always returned (its history stays readable), but a new
// one can't be started with someone either side has blocked.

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
    return { chat: await chatDTOFor(currentUserId, populated!), isNew: false };
  }

  const state = await pairBlockState(currentUserId, targetUserId);
  if (state.bGone) throw new ApiError(404, "Target user not found");
  if (state.aBlockedB) throw new ApiError(403, "Unblock this person to message them");
  if (state.bBlockedA) throw new ApiError(403, "You can't message this person");

  const { chat, created } = await createDirectChatOnce({
    type: "direct",
    members: [currentUserId, targetUserId],
    admins: [],
    createdBy: currentUserId as unknown as never,
  });

  const populated = await findChatByIdWithMembers(chat._id.toString());
  // Lost a race with the other person starting the same chat: theirs is ours
  if (!created) return { chat: await chatDTOFor(currentUserId, populated!), isNew: false };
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
  if (uniqueMembers.length > MAX_GROUP_MEMBERS) {
    throw new ApiError(400, `A group can have at most ${MAX_GROUP_MEMBERS} members`);
  }
  if (!uniqueMembers.every((id) => Types.ObjectId.isValid(id))) {
    throw new ApiError(400, "Invalid member id");
  }
  await assertCanAddToGroup(
    createdBy,
    uniqueMembers.filter((id) => id !== createdBy),
  );

  const chat = await createChat({
    type: "group",
    name,
    avatar,
    members: uniqueMembers as unknown as never,
    admins: [createdBy as unknown as never],
    createdBy: createdBy as unknown as never,
  });

  const chatId = chat._id.toString();
  const [creator] = await people([createdBy]);
  await postSystemMessage(chatId, "group_created", creator, [], name);

  const populated = await findChatByIdWithMembers(chatId);
  return announceNewChat(populated!);
};

// ─── Get all chats for the current user ──────────────────────────────────────

// Everything by default (the client keeps the whole list live). Long lists
// can be paged with `limit` + `before` (the last chat's updatedAt).
export const getUserChatsService = async (
  userId: string,
  page: { limit?: number; before?: Date } = {},
): Promise<ChatDTO[]> => toChatDTOsFor(userId, await findChatsByUserId(userId, page));

// ─── Get a single chat (must be a member) ────────────────────────────────────

export const getChatByIdService = async (chatId: string, userId: string): Promise<ChatDTO> => {
  if (!Types.ObjectId.isValid(chatId)) throw new ApiError(404, "Chat not found");
  const isMember = await isChatMember(chatId, userId);
  if (!isMember) throw new ApiError(403, "You are not a member of this chat");

  const chat = await findChatByIdWithMembers(chatId);
  if (!chat) throw new ApiError(404, "Chat not found");

  return chatDTOFor(userId, chat);
};

// ─── Add members to a group chat ─────────────────────────────────────────────

export const addMembersService = async (
  chatId: string,
  requesterId: string,
  memberIds: string[],
): Promise<ChatDTO> => {
  if (!memberIds.every((id) => typeof id === "string" && Types.ObjectId.isValid(id))) {
    throw new ApiError(400, "Invalid member id");
  }
  const chat = await requireGroupAdmin(chatId, requesterId, "add members");

  const existing = new Set(memberIdsOf(chat));
  const added = [...new Set(memberIds)].filter((id) => !existing.has(id));
  if (added.length === 0) throw new ApiError(400, "Everyone you picked is already in the group");
  if (existing.size + added.length > MAX_GROUP_MEMBERS) {
    throw new ApiError(
      400,
      `A group can have at most ${MAX_GROUP_MEMBERS} members (${MAX_GROUP_MEMBERS - existing.size} more can join)`,
    );
  }
  await assertCanAddToGroup(requesterId, added);

  const updated = await addMembersToGroup(chatId, added);
  await initMemberStates(chatId, added, new Date());
  const dto = await toSharedChatDTO(updated!);

  // Existing members see the new member list; new members get the whole chat
  toChat(chatId).emit("chat:updated", dto);
  joinChatRoom(added, chatId);
  toUsers(added).emit("chat:new", { ...dto, unreadCount: 0 });

  const [actor, ...targets] = await people([requesterId, ...added]);
  await postSystemMessage(chatId, "member_added", actor, targets);
  return dto;
};

// ─── Remove a member, or leave ───────────────────────────────────────────────
// Admins can remove anyone; anyone can remove themselves (leave). If the last
// admin goes, the longest-standing member becomes admin. A group nobody is
// left in is closed.

export const removeMemberService = async (
  chatId: string,
  requesterId: string,
  memberId: string,
): Promise<ChatDTO | null> => {
  if (!Types.ObjectId.isValid(memberId)) throw new ApiError(400, "Invalid member id");
  const chat = await requireGroup(chatId);

  const isSelf = requesterId === memberId;
  if (!memberIdsOf(chat).includes(requesterId)) {
    throw new ApiError(403, "You are not a member of this chat");
  }
  if (!isSelf && !isAdminOf(chat, requesterId)) {
    throw new ApiError(403, "Only admins can remove other members");
  }
  if (!memberIdsOf(chat).includes(memberId)) {
    throw new ApiError(404, "That person isn't in this group");
  }

  const [actor, target] = await people([requesterId, memberId]);
  let updated = await removeMemberFromGroup(chatId, memberId);
  await deleteMemberState(chatId, memberId);

  // Cut the removed member's sockets off before telling the rest
  leaveChatRoom([memberId], chatId);
  toUsers([memberId]).emit("chat:removed", { chatId });

  const remaining = updated ? memberIdsOf(updated) : [];
  if (remaining.length === 0) {
    await deactivateChat(chatId);
    return null;
  }

  if (isSelf) await postSystemMessage(chatId, "member_left", actor);
  else await postSystemMessage(chatId, "member_removed", actor, [target]);

  // Never leave a group without an admin: the longest-standing member takes over
  if (updated!.admins.length === 0) {
    const heir = remaining[0];
    updated = await addGroupAdmin(chatId, heir);
    const [heirPerson] = await people([heir]);
    await postSystemMessage(chatId, "admin_assigned", heirPerson);
  }

  return broadcastUpdate(updated!);
};

// ─── Rename a group ───────────────────────────────────────────────────────────

export const renameGroupService = async (
  chatId: string,
  requesterId: string,
  name: string,
): Promise<ChatDTO> => {
  const chat = await requireGroupAdmin(chatId, requesterId, "rename the group");
  if (chat.name === name) return toSharedChatDTO((await findChatByIdWithMembers(chatId))!);

  const updated = await renameGroup(chatId, name);
  const dto = await broadcastUpdate(updated!);
  const [actor] = await people([requesterId]);
  await postSystemMessage(chatId, "group_renamed", actor, [], name);
  return dto;
};

// ─── Promote / demote admins ──────────────────────────────────────────────────
// Admins can make any member an admin, or take it away. A group always keeps
// at least one admin, so the last one can't step down (they can leave).

export const setAdminService = async (
  chatId: string,
  requesterId: string,
  memberId: string,
  makeAdmin: boolean,
): Promise<ChatDTO> => {
  if (!Types.ObjectId.isValid(memberId)) throw new ApiError(400, "Invalid member id");
  const chat = await requireGroupAdmin(
    chatId,
    requesterId,
    makeAdmin ? "add admins" : "remove admins",
  );
  if (!memberIdsOf(chat).includes(memberId)) {
    throw new ApiError(404, "That person isn't in this group");
  }

  const already = isAdminOf(chat, memberId);
  if (makeAdmin === already) {
    return toSharedChatDTO((await findChatByIdWithMembers(chatId))!);
  }
  if (!makeAdmin && chat.admins.length <= 1) {
    throw new ApiError(400, "A group needs at least one admin. Make someone else admin first.");
  }

  const updated = makeAdmin
    ? await addGroupAdmin(chatId, memberId)
    : await removeGroupAdmin(chatId, memberId);
  const dto = await broadcastUpdate(updated!);

  const [actor, target] = await people([requesterId, memberId]);
  await postSystemMessage(chatId, makeAdmin ? "admin_promoted" : "admin_demoted", actor, [target]);
  return dto;
};

// ─── Update group avatar ──────────────────────────────────────────────────────

/** Run before uploading, so non-admins can't put files on Cloudinary. */
export const assertCanChangeGroupAvatar = async (
  chatId: string,
  requesterId: string,
): Promise<void> => {
  await requireGroupAdmin(chatId, requesterId, "change the group photo");
};

export const updateGroupAvatarService = async (
  chatId: string,
  requesterId: string,
  avatarUrl: string,
): Promise<ChatDTO> => {
  const before = await requireGroupAdmin(chatId, requesterId, "change the group photo");

  const updated = await updateGroupAvatar(chatId, avatarUrl);
  if (before.avatar && before.avatar !== avatarUrl) await discardOwnedImage(before.avatar);
  const dto = await broadcastUpdate(updated!);
  const [actor] = await people([requesterId]);
  await postSystemMessage(chatId, "group_avatar_changed", actor);
  return dto;
};

// ─── Blocking ─────────────────────────────────────────────────────────────────
// After a block or unblock, both people's copies of their direct chat (if
// any) refresh: the blocked person learns they can't send any more.

export const refreshDirectChatFor = async (a: string, b: string): Promise<void> => {
  const existing = await findDirectChat(a, b);
  if (!existing) return;
  const chat = await findChatByIdWithMembers(existing._id.toString());
  if (!chat) return;
  const [forA, forB] = await Promise.all([chatDTOFor(a, chat), chatDTOFor(b, chat)]);
  toUsers([a]).emit("chat:updated", forA);
  toUsers([b]).emit("chat:updated", forB);
};
