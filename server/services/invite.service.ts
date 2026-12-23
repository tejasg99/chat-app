// ─── Group invites (S27) ──────────────────────────────────────────────────────
// Someone whose settings don't let you add them to groups gets an invite. They
// see the group's name, photo and size, and who asked; nothing else until they
// accept.

import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";
import {
  acceptGroupInvite,
  findChatById,
  findChatByIdWithMembers,
  findGroupInvites,
  findGroupsInvitingUser,
  removeGroupInvite,
} from "../repositories/chat.repository.ts";
import { initMemberStates } from "../repositories/chatMemberState.repository.ts";
import { findUserNames } from "../repositories/user.repository.ts";
import { chatDTOFor, memberIdsOf, sendChatUpdate } from "./chatView.service.ts";
import { postSystemMessage } from "./message.service.ts";
import { joinChatRoom, toUsers } from "../sockets/realtime.ts";
import { toGroupInviteDTO } from "../utils/serializers.ts";
import type { ChatDTO, GroupInviteDTO } from "../types/index.ts";

const GONE = "This invite is no longer there";

export const getInvitesService = async (userId: string): Promise<GroupInviteDTO[]> =>
  (await findGroupsInvitingUser(userId))
    .map((group) => toGroupInviteDTO(group, userId))
    .filter((invite): invite is GroupInviteDTO => !!invite);

/** Tells people about invites just added to `chatId`. */
export const announceInvites = async (chatId: string, userIds: string[]): Promise<void> => {
  for (const userId of userIds) {
    const invite = (await getInvitesService(userId)).find((i) => i.chatId === chatId);
    if (invite) toUsers([userId]).emit("invite:new", invite);
  }
};

export const acceptInviteService = async (chatId: string, userId: string): Promise<ChatDTO> => {
  if (!isObjectId(chatId)) throw new ApiError(404, GONE);
  const group = await findChatById(chatId);
  if (!group?.invites?.some((i) => i.user.toString() === userId)) throw new ApiError(404, GONE);

  // Before the membership, so there is no moment where they are in without their limit
  const at = new Date();
  await initMemberStates(
    chatId,
    [userId],
    at,
    group.hideHistory === false && !group.encryptedAt ? undefined : at,
  );
  const joined = await acceptGroupInvite(chatId, userId);
  if (!joined) throw new ApiError(404, GONE);

  joinChatRoom([userId], chatId);
  // The invite goes last: a client that still has it knows they joined, not that
  // someone added them
  toUsers([userId]).emit("chat:new", await chatDTOFor(userId, joined));
  toUsers([userId]).emit("invite:removed", { chatId });
  await sendChatUpdate(
    joined,
    memberIdsOf(joined).filter((id) => id !== userId),
  );

  const name = (await findUserNames([userId])).get(userId) ?? "Someone";
  await postSystemMessage(chatId, "member_joined", { id: userId, name });
  return chatDTOFor(userId, (await findChatByIdWithMembers(chatId))!);
};

/** Takes an invite away: turned down by the person, or taken back by an admin. */
export const removeInvite = async (chatId: string, userId: string): Promise<boolean> => {
  const group = await removeGroupInvite(chatId, userId);
  if (!group) return false;
  toUsers([userId]).emit("invite:removed", { chatId });
  // Only admins see who is invited
  await sendChatUpdate(group, group.admins.map(String));
  return true;
};

export const declineInviteService = async (chatId: string, userId: string): Promise<void> => {
  if (!isObjectId(chatId) || !(await removeInvite(chatId, userId))) throw new ApiError(404, GONE);
};

/** Drops the invites matching `match` everywhere (a block, a deleted account). */
export const removeInvitesMatching = async (match: {
  user?: string;
  by?: string;
}): Promise<void> => {
  for (const { chatId, user } of await findGroupInvites(match)) await removeInvite(chatId, user);
};
