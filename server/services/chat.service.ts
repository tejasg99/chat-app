import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";

/** Most people a group can hold, creator included */
export const MAX_GROUP_MEMBERS = 50;
import {
  findDirectChat,
  findChatById,
  findChatByIdWithMembers,
  findChatsByUserId,
  findSharedChats,
  createChat,
  createDirectChatOnce,
  isChatMember,
  addGroupInvites,
  addMembersToGroup,
  removeMemberFromGroup,
  replaceGroupAvatar,
  updateGroupSettings,
  addGroupAdmin,
  removeGroupAdmin,
  deactivateChat,
  setChatEncrypted,
  setChatTimer,
} from "../repositories/chat.repository.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { findUserGates, findUserNames } from "../repositories/user.repository.ts";
import { env } from "../config/env.ts";
import { firstMessageGoesTo, pairBlockState, sortGroupAdditions } from "./block.service.ts";
import { chatDTOFor, chatDTOsFor, memberIdsOf, sendChatUpdate } from "./chatView.service.ts";
import { announceInvites, removeInvite } from "./invite.service.ts";
import { acceptRequestService } from "./request.service.ts";
import {
  postSystemMessage,
  requireAccess,
  requireCanPost,
  type SystemPerson,
} from "./message.service.ts";
import {
  clearChatFor,
  deleteMemberState,
  findHiddenChatIds,
  initMemberStates,
  unhideChat,
} from "../repositories/chatMemberState.repository.ts";
import { privacyOf } from "../utils/privacy.ts";
import { isTimerChoice } from "../utils/timer.ts";
import { joinChatRoom, leaveChatRoom, toUsers } from "../sockets/realtime.ts";
import { discardImage } from "./upload.service.ts";
import type {
  AvatarImage,
  ChatDTO,
  IChat,
  CreateDirectChatInput,
  CreateGroupChatInput,
} from "../types/index.ts";

/** The disappearing-message timer someone gives the chats they start (Settings) */
const defaultTimerOf = async (userId: string): Promise<number> => {
  const timer = privacyOf((await findUserById(userId)) ?? undefined).defaultTimer;
  return isTimerChoice(timer) ? timer : 0;
};

/** Records in a new chat that it starts with a timer. Part of the chat when it's announced. */
const announceTimer = async (chatId: string, userId: string, seconds: number): Promise<void> => {
  const [actor] = await people([userId]);
  await postSystemMessage(chatId, "timer_changed", actor, [], String(seconds), { silent: true });
};

/** Whether everyone given has encrypted chats set up */
const allHaveE2ee = async (ids: string[]): Promise<boolean> => {
  const gates = await findUserGates(ids);
  return gates.length === ids.length && gates.every((u) => u.e2ee === true && !u.deletedAt);
};

/** Names for system messages, in the order given. */
const people = async (ids: string[]): Promise<SystemPerson[]> => {
  const names = await findUserNames(ids);
  return ids.map((id) => ({ id, name: names.get(id) ?? "Someone" }));
};

const isAdminOf = (chat: IChat, userId: string): boolean =>
  chat.admins.some((id) => id.toString() === userId);

/** Loads a group chat (404 / 400 otherwise). */
const requireGroup = async (chatId: string): Promise<IChat> => {
  if (!isObjectId(chatId)) throw new ApiError(404, "Chat not found");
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

/** Sends members the changed chat, and returns it as `viewerId` sees it. */
const broadcastUpdate = async (chat: IChat, viewerId: string): Promise<ChatDTO> => {
  await sendChatUpdate(chat);
  return chatDTOFor(viewerId, chat);
};

const sendNewChat = async (chat: IChat, userIds: string[]): Promise<void> => {
  for (const id of userIds) toUsers([id]).emit("chat:new", await chatDTOFor(id, chat));
};

/**
 * Brings a brand-new chat to life for its members: everything counts as read,
 * their sockets join the room, and each of their tabs gets `chat:new`. Someone
 * with a message request hears of it with the first message instead.
 */
const announceNewChat = async (chat: IChat): Promise<void> => {
  const chatId = chat._id.toString();
  const members = memberIdsOf(chat);
  await initMemberStates(chatId, members, new Date());
  joinChatRoom(members, chatId);
  await sendNewChat(
    chat,
    members.filter((id) => chat.request?.to.toString() !== id),
  );
};

// ─── Create or fetch a direct (1:1) chat ─────────────────────────────────────
// An existing chat is always returned (its history stays readable), but a new
// one can't be started with someone either side has blocked. A new one with
// someone you share no chat with is a message request (request.service.ts).

export const getOrCreateDirectChatService = async (
  input: CreateDirectChatInput,
): Promise<{ chat: ChatDTO; isNew: boolean }> => {
  const { currentUserId, targetUserId, beforeCreate, matched = false } = input;

  if (currentUserId === targetUserId) {
    throw new ApiError(400, "Cannot create a chat with yourself");
  }

  if (!isObjectId(targetUserId)) throw new ApiError(404, "Target user not found");
  const targetUser = await findUserById(targetUserId);
  if (!targetUser) throw new ApiError(404, "Target user not found");

  // Return existing chat if one already exists
  const existing = await findDirectChat(currentUserId, targetUserId);
  if (existing) {
    // Their request never got anywhere (nothing written, or deleted) and now the other
    // person wants to talk: that's a yes
    const { request } = existing;
    const isMine = request?.to.toString() === currentUserId;
    if (request && isMine && (matched || request.declinedAt || request.count === 0)) {
      const chat = await acceptRequestService(existing._id.toString(), currentUserId);
      return { chat, isNew: false };
    }
    // Opening a chat you deleted brings it back, still without the old history
    await unhideChat(existing._id.toString(), currentUserId);
    const populated = await findChatByIdWithMembers(existing._id.toString());
    return { chat: await chatDTOFor(currentUserId, populated!), isNew: false };
  }

  const state = await pairBlockState(currentUserId, targetUserId);
  if (state.bGone) throw new ApiError(404, "Target user not found");
  if (state.aBlockedB) throw new ApiError(403, "Unblock this person to message them");
  if (state.bBlockedA) throw new ApiError(403, "You can't message this person");

  const goesTo = matched ? "chat" : await firstMessageGoesTo(currentUserId, targetUserId);
  await beforeCreate?.();

  const [timer, encrypt] = await Promise.all([
    defaultTimerOf(currentUserId),
    // A new chat starts encrypted whenever both people can read it that way (M15)
    env.encryptNewDms && allHaveE2ee([currentUserId, targetUserId]),
  ]);
  const { chat, created } = await createDirectChatOnce({
    type: "direct",
    members: [currentUserId, targetUserId],
    admins: [],
    createdBy: currentUserId as unknown as never,
    ...(timer > 0 && { disappearAfter: timer }),
    ...(encrypt && { encryptedAt: new Date() }),
    ...(goesTo === "requests" && {
      request: {
        from: currentUserId as unknown as never,
        to: targetUserId as unknown as never,
        count: 0,
      },
    }),
  });

  // Lost a race with the other person starting the same chat: theirs is ours
  if (!created) {
    const theirs = await findChatByIdWithMembers(chat._id.toString());
    return { chat: await chatDTOFor(currentUserId, theirs!), isNew: false };
  }
  if (encrypt) {
    const [actor] = await people([currentUserId]);
    await postSystemMessage(chat._id.toString(), "encryption_on", actor, [], undefined, {
      silent: true,
    });
  }
  if (timer > 0) await announceTimer(chat._id.toString(), currentUserId, timer);
  const populated = await findChatByIdWithMembers(chat._id.toString());
  await announceNewChat(populated!);
  return { chat: await chatDTOFor(currentUserId, populated!), isNew: true };
};

// ─── Create a group chat ──────────────────────────────────────────────────────

export const createGroupChatService = async (input: CreateGroupChatInput): Promise<ChatDTO> => {
  const { name, members, createdBy, hideHistory } = input;

  // Ensure creator is always in the members list
  const uniqueMembers = [...new Set([createdBy, ...members])];

  if (uniqueMembers.length < 3) {
    throw new ApiError(400, "A group chat requires at least 3 members including you");
  }
  if (uniqueMembers.length > MAX_GROUP_MEMBERS) {
    throw new ApiError(400, `A group can have at most ${MAX_GROUP_MEMBERS} members`);
  }
  if (!uniqueMembers.every(isObjectId)) {
    throw new ApiError(400, "Invalid member id");
  }
  const { add, invite } = await sortGroupAdditions(
    createdBy,
    uniqueMembers.filter((id) => id !== createdBy),
  );

  const timer = await defaultTimerOf(createdBy);
  const chat = await createChat({
    type: "group",
    name,
    members: [createdBy, ...add] as unknown as never,
    admins: [createdBy as unknown as never],
    createdBy: createdBy as unknown as never,
    ...(hideHistory !== undefined && { hideHistory }),
    ...(timer > 0 && { disappearAfter: timer }),
  });

  const chatId = chat._id.toString();
  await addGroupInvites(chatId, invite, createdBy);
  const [creator] = await people([createdBy]);
  await postSystemMessage(chatId, "group_created", creator, [], name, { silent: true });
  if (timer > 0) await announceTimer(chatId, createdBy, timer);

  const populated = await findChatByIdWithMembers(chatId);
  await announceNewChat(populated!);
  await announceInvites(chatId, invite);
  return chatDTOFor(createdBy, populated!);
};

// ─── Get all chats for the current user ──────────────────────────────────────

// Everything by default (the client keeps the whole list live). Long lists
// can be paged with `limit` + `before` (the last chat's updatedAt).
export const getUserChatsService = async (
  userId: string,
  page: { limit?: number; before?: Date } = {},
): Promise<ChatDTO[]> =>
  chatDTOsFor(
    userId,
    await findChatsByUserId(userId, { ...page, hidden: await findHiddenChatIds(userId) }),
  );

// ─── Get a single chat (must be a member) ────────────────────────────────────

export const getChatByIdService = async (chatId: string, userId: string): Promise<ChatDTO> => {
  if (!isObjectId(chatId)) throw new ApiError(404, "Chat not found");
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
  if (!memberIds.every(isObjectId)) {
    throw new ApiError(400, "Invalid member id");
  }
  const chat = await requireGroupAdmin(chatId, requesterId, "add members");

  const existing = new Set(memberIdsOf(chat));
  const invited = new Set((chat.invites ?? []).map((i) => i.user.toString()));
  const picked = [...new Set(memberIds)].filter((id) => !existing.has(id));
  if (picked.length === 0) throw new ApiError(400, "Everyone you picked is already in the group");
  const taken = existing.size + invited.size;
  // Someone with an invite already has a place
  if (taken + picked.filter((id) => !invited.has(id)).length > MAX_GROUP_MEMBERS) {
    throw new ApiError(
      400,
      `A group can have at most ${MAX_GROUP_MEMBERS} members (${MAX_GROUP_MEMBERS - taken} more can join)`,
    );
  }
  const { add: added, invite } = await sortGroupAdditions(requesterId, picked);
  const newlyInvited = invite.filter((id) => !invited.has(id));
  if (added.length === 0 && newlyInvited.length === 0) {
    throw new ApiError(400, "Everyone you picked has already been invited");
  }

  await addGroupInvites(chatId, newlyInvited, requesterId);
  if (added.length > 0) {
    // Before the membership, so there is no moment where they are in without their limit
    const at = new Date();
    await initMemberStates(chatId, added, at, chat.hideHistory === false ? undefined : at);
    await addMembersToGroup(chatId, added);
  }
  const updated = (await findChatByIdWithMembers(chatId))!;

  // Existing members see the new member list; new members get the whole chat
  await sendChatUpdate(updated, [...existing]);
  joinChatRoom(added, chatId);
  await sendNewChat(updated, added);
  for (const userId of added.filter((id) => invited.has(id))) {
    toUsers([userId]).emit("invite:removed", { chatId });
  }
  await announceInvites(chatId, newlyInvited);

  if (added.length > 0) {
    const [actor, ...targets] = await people([requesterId, ...added]);
    await postSystemMessage(chatId, "member_added", actor, targets);
  }
  return chatDTOFor(requesterId, updated);
};

// ─── Remove a member, or leave ───────────────────────────────────────────────
// Admins can remove anyone; anyone can remove themselves (leave). If the last
// admin goes, the longest-standing member becomes admin. A group nobody is
// left in is closed. An admin can also take back an invite this way.

export const removeMemberService = async (
  chatId: string,
  requesterId: string,
  memberId: string,
): Promise<ChatDTO | null> => {
  if (!isObjectId(memberId)) throw new ApiError(400, "Invalid member id");
  const chat = await requireGroup(chatId);

  const isSelf = requesterId === memberId;
  if (!memberIdsOf(chat).includes(requesterId)) {
    throw new ApiError(403, "You are not a member of this chat");
  }
  if (!isSelf && !isAdminOf(chat, requesterId)) {
    throw new ApiError(403, "Only admins can remove other members");
  }
  if (!memberIdsOf(chat).includes(memberId)) {
    if (!(await removeInvite(chatId, memberId))) {
      throw new ApiError(404, "That person isn't in this group");
    }
    return chatDTOFor(requesterId, (await findChatByIdWithMembers(chatId))!);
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
    // Nobody is left to join
    for (const invite of chat.invites ?? []) {
      toUsers([invite.user.toString()]).emit("invite:removed", { chatId });
    }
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

  const dto = await broadcastUpdate(updated!, requesterId);
  // Whoever left has no business with the group any more
  return isSelf ? null : dto;
};

// ─── Change a group's name or settings ────────────────────────────────────────

export const updateGroupService = async (
  chatId: string,
  requesterId: string,
  settings: { name?: string; hideHistory?: boolean },
): Promise<ChatDTO> => {
  const chat = await requireGroupAdmin(chatId, requesterId, "change the group");
  const renamed = settings.name !== undefined && settings.name !== chat.name;
  const historyChanged =
    settings.hideHistory !== undefined && settings.hideHistory !== (chat.hideHistory !== false);
  if (!renamed && !historyChanged) {
    return chatDTOFor(requesterId, (await findChatByIdWithMembers(chatId))!);
  }

  const updated = await updateGroupSettings(chatId, settings);
  const dto = await broadcastUpdate(updated!, requesterId);
  if (renamed) {
    const [actor] = await people([requesterId]);
    await postSystemMessage(chatId, "group_renamed", actor, [], settings.name);
  }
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
  if (!isObjectId(memberId)) throw new ApiError(400, "Invalid member id");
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
    return chatDTOFor(requesterId, (await findChatByIdWithMembers(chatId))!);
  }
  if (!makeAdmin && chat.admins.length <= 1) {
    throw new ApiError(400, "A group needs at least one admin. Make someone else admin first.");
  }

  const updated = makeAdmin
    ? await addGroupAdmin(chatId, memberId)
    : await removeGroupAdmin(chatId, memberId);
  const dto = await broadcastUpdate(updated!, requesterId);

  const [actor, target] = await people([requesterId, memberId]);
  await postSystemMessage(chatId, makeAdmin ? "admin_promoted" : "admin_demoted", actor, [target]);
  return dto;
};

// ─── Update group avatar ──────────────────────────────────────────────────────

/** Runs before the file is read (see chat.routes.ts), so non-admins can't upload anything. */
export const assertCanChangeGroupAvatar = async (
  chatId: string,
  requesterId: string,
): Promise<void> => {
  await requireGroupAdmin(chatId, requesterId, "change the group photo");
};

export const updateGroupAvatarService = async (
  chatId: string,
  requesterId: string,
  image: AvatarImage,
): Promise<ChatDTO> => {
  await requireGroupAdmin(chatId, requesterId, "change the group photo");

  const before = await replaceGroupAvatar(chatId, image);
  await discardImage(before?.avatarPublicId);
  const dto = await broadcastUpdate((await findChatByIdWithMembers(chatId))!, requesterId);
  const [actor] = await people([requesterId]);
  await postSystemMessage(chatId, "group_avatar_changed", actor);
  return dto;
};

// ─── Blocking ─────────────────────────────────────────────────────────────────
// After a block or unblock, both people get every chat they share again: avatars,
// receipts, presence and whether they can send all depend on it.

export const refreshSharedChats = async (a: string, b: string): Promise<void> => {
  for (const chat of await findSharedChats(a, b)) await sendChatUpdate(chat, [a, b]);
};

// ─── Clear and delete chat (M14) ──────────────────────────────────────────────
// For one person only. Clearing hides everything sent so far from them, for good;
// deleting also takes the chat out of their list until the next message, which
// brings it back without the old history. The other members notice nothing.

export const clearChatService = async (
  chatId: string,
  userId: string,
  { hide = false }: { hide?: boolean } = {},
): Promise<{ at: string }> => {
  const audience = await requireAccess(chatId, userId);
  if (hide && audience.type === "group") {
    throw new ApiError(400, "Leave the group to remove it from your chats");
  }
  const at = new Date();
  await clearChatFor(chatId, userId, at, { hide });
  // This person's other tabs and devices
  if (hide) toUsers([userId]).emit("chat:removed", { chatId, hidden: true });
  else toUsers([userId]).emit("chat:cleared", { chatId, at: at.toISOString() });
  return { at: at.toISOString() };
};

// ─── Disappearing messages (M14) ──────────────────────────────────────────────
// Either person in a direct chat can change the timer, an admin in a group. It
// applies to messages sent from then on, and a notice in the chat says who set it.

export const setChatTimerService = async (
  chatId: string,
  userId: string,
  seconds: number,
): Promise<ChatDTO> => {
  if (!isTimerChoice(seconds)) throw new ApiError(400, "Choose off, 24 hours, 7 days or 90 days");
  const audience = await requireCanPost(chatId, userId);
  if (audience.type === "group" && !audience.admins.includes(userId)) {
    throw new ApiError(403, "Only admins can change disappearing messages");
  }
  if (audience.disappearAfter === seconds) {
    return chatDTOFor(userId, (await findChatByIdWithMembers(chatId))!);
  }
  const updated = await setChatTimer(chatId, seconds);
  if (!updated) throw new ApiError(404, "Chat not found");
  const dto = await broadcastUpdate(updated, userId);
  const [actor] = await people([userId]);
  await postSystemMessage(chatId, "timer_changed", actor, [], String(seconds));
  return { ...dto, disappearAfter: seconds };
};

// ─── Encryption (M15) ─────────────────────────────────────────────────────────
// Either person turns it on for a direct chat once both have it set up. It can't be
// turned off: messages sent before stay as they were, and none after can be readable.

export const turnOnEncryptionService = async (chatId: string, userId: string): Promise<ChatDTO> => {
  const audience = await requireCanPost(chatId, userId);
  if (audience.type !== "direct") {
    throw new ApiError(400, "Only chats between two people can be encrypted for now");
  }
  if (audience.request) throw new ApiError(400, "Wait until they accept your request");
  if (!(await allHaveE2ee(audience.members))) {
    throw new ApiError(409, "Both of you need to set up encrypted chats in Settings first", [
      "not_set_up",
    ]);
  }
  const updated = await setChatEncrypted(chatId);
  // Already on, or the other person was faster
  if (!updated) return chatDTOFor(userId, (await findChatByIdWithMembers(chatId))!);
  const dto = await broadcastUpdate(updated, userId);
  const [actor] = await people([userId]);
  await postSystemMessage(chatId, "encryption_on", actor);
  return dto;
};
