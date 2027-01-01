import { deleteAllCrypto } from "../repositories/crypto.repository.ts";
import bcrypt from "bcrypt";
import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";
import {
  findUserByIdFull,
  replaceUserAvatar,
  updateUserById,
  updateUserPrivacy,
  findUserByFullEmail,
  setUserOnlineStatus,
  blockUser,
  unblockUser,
  searchUsers,
  findBlockedUsersOf,
  anonymiseUser,
  setUserBanned,
} from "../repositories/user.repository.ts";
import { findUserById, findUserByIdWithPassword } from "../repositories/auth.repository.ts";
import {
  areContacts,
  contactsAmong,
  declineRequest,
  findDirectChatsByUserId,
  findGroupIdsByUserId,
  findRequestsFrom,
} from "../repositories/chat.repository.ts";
import { getCache, setCache, CACHE_TTL, userProfileCacheKey } from "../config/redis.ts";
import { refreshSharedChats, removeMemberService } from "./chat.service.ts";
import { sendChatUpdate } from "./chatView.service.ts";
import { removeInvitesMatching } from "./invite.service.ts";
import { presencePrivacyChanged, syncPresenceBetween } from "./presence.service.ts";
import { endAllSessions } from "./session.service.ts";
import { disconnectUser, toUsers } from "../sockets/realtime.ts";
import { toPublicUser, toUserProfile, toUserSummary } from "../utils/serializers.ts";
import { canSeeAvatar, canSeePresence, privacyOf } from "../utils/privacy.ts";
import { logger } from "../utils/logger.ts";
import { discardImage } from "./upload.service.ts";
import { recordModeration } from "./moderationLog.service.ts";
import { deleteAllMessagesOfService } from "./dataExport.service.ts";
import type {
  AvatarImage,
  IUser,
  PrivacySettings,
  PublicUserDTO,
  UpdateProfileInput,
  UserProfileDTO,
  UserSummaryDTO,
} from "../types/index.ts";

// The profile cache is cleared by the User model itself on every write
// (see models/user.model.ts), so no code path has to remember to bust it.
const userCacheKey = userProfileCacheKey;

export const getProfileService = async (userId: string): Promise<IUser> => {
  // Check Redis cache first
  const cached = await getCache<IUser>(userCacheKey(userId));
  if (cached) return cached;

  const user = await findUserByIdFull(userId);
  if (!user) throw new ApiError(404, "User not found");

  // Hydrate the cache for subsequent requests
  await setCache(userCacheKey(userId), user, CACHE_TTL.USER_PROFILE);

  return user;
};

/** Someone's profile as `viewerId` may see it: name and photo, more for contacts (S21). */
export const getUserProfileService = async (
  userId: string,
  viewerId: string,
): Promise<UserProfileDTO> => {
  const [user, viewer, isContact] = await Promise.all([
    getProfileService(userId),
    getProfileService(viewerId),
    areContacts(viewerId, userId),
  ]);
  const isSelf = userId === viewerId;
  const blocked = [[user, viewerId] as const, [viewer, userId] as const].some(([who, other]) =>
    (who.blockedUsers ?? []).some((id) => String(id) === other),
  );
  return toUserProfile(user, {
    presence: canSeePresence(viewer, user, isContact),
    hideAvatar: !canSeeAvatar(viewer, user),
    isContact: isSelf || (isContact && !blocked),
  });
};

// ─── Privacy settings ─────────────────────────────────────────────────────────

export const updatePrivacyService = async (
  userId: string,
  settings: Partial<PrivacySettings>,
): Promise<PrivacySettings> => {
  const before = privacyOf(await getProfileService(userId));
  const user = await updateUserPrivacy(userId, settings);
  if (!user) throw new ApiError(404, "User not found");
  const privacy = privacyOf(user);

  toUsers([userId]).emit("user:privacy", { privacy });
  if (privacy.lastSeen !== before.lastSeen) await presencePrivacyChanged(userId);
  return privacy;
};

export const updateProfileService = async (
  userId: string,
  update: UpdateProfileInput,
): Promise<IUser> => {
  const user = await updateUserById(userId, update);
  if (!user) throw new ApiError(404, "User not found");
  return user;
};

/** Sets an avatar this server just uploaded, and deletes the upload it replaces. */
export const setAvatarService = async (userId: string, image: AvatarImage): Promise<IUser> => {
  const before = await replaceUserAvatar(userId, image);
  const user = before && (await findUserByIdFull(userId));
  if (!user) throw new ApiError(404, "User not found");
  await discardImage(before.avatarPublicId);
  return user;
};

export const setOnlineStatusService = async (userId: string, isOnline: boolean): Promise<void> => {
  await setUserOnlineStatus(userId, isOnline);
};

/** After a block list changes: the blocker's tabs, and what each side now sees of the other. */
const announceBlockChange = async (userId: string, targetId: string): Promise<string[]> => {
  const user = await findUserById(userId);
  const blockedUsers = (user?.blockedUsers ?? []).map(String);
  toUsers([userId]).emit("user:blocks", { blockedUsers });
  await refreshSharedChats(userId, targetId);
  await syncPresenceBetween(userId, targetId);
  return blockedUsers;
};

export const blockUserService = async (userId: string, targetId: string): Promise<string[]> => {
  if (userId === targetId) throw new ApiError(400, "Cannot block yourself");

  if (!isObjectId(targetId)) throw new ApiError(404, "User to block not found");
  const target = await findUserById(targetId);
  if (!target) throw new ApiError(404, "User to block not found");

  await blockUser(userId, targetId);
  // Whatever they were waiting on from each other is settled too
  for (const { chatId } of await findRequestsFrom(targetId, userId)) {
    if (await declineRequest(chatId, userId)) toUsers([userId]).emit("chat:removed", { chatId });
  }
  await removeInvitesMatching({ user: userId, by: targetId });
  await removeInvitesMatching({ user: targetId, by: userId });
  return announceBlockChange(userId, targetId);
};

export const unblockUserService = async (userId: string, targetId: string): Promise<string[]> => {
  if (!isObjectId(targetId)) throw new ApiError(404, "User not found");
  await unblockUser(userId, targetId);
  return announceBlockChange(userId, targetId);
};

export const getBlockedUsersService = async (userId: string): Promise<UserSummaryDTO[]> =>
  (await findBlockedUsersOf(userId)).map((u) => toUserSummary(u, userId));

// ─── Delete account ───────────────────────────────────────────────────────────
// Leaves every group (so admin hand-over and "X left" happen as usual),
// anonymises the user, ends every session and drops their sockets. Their
// messages stay, from "Deleted account", unless they ask for those to go too
// (S37): then every message and photo they sent is deleted for everyone.
// Accounts with a password must confirm it.

export const deleteAccountService = async (
  userId: string,
  password?: string,
  { deleteMessages = false }: { deleteMessages?: boolean } = {},
): Promise<void> => {
  const user = await findUserByIdWithPassword(userId);
  if (!user || user.deletedAt) throw new ApiError(404, "User not found");
  if (user.password) {
    if (!password) throw new ApiError(400, "Enter your password to delete your account");
    if (!(await bcrypt.compare(password, user.password))) {
      throw new ApiError(401, "Password is incorrect");
    }
  }

  if (deleteMessages) await deleteAllMessagesOfService(userId);

  for (const chatId of await findGroupIdsByUserId(userId)) {
    try {
      await removeMemberService(chatId, userId, userId);
    } catch (err) {
      logger.warn({ err, chatId, userId }, "Leaving group during account deletion failed");
    }
  }

  await removeInvitesMatching({ user: userId });
  await removeInvitesMatching({ by: userId });
  for (const { chatId, to } of await findRequestsFrom(userId)) {
    if (await declineRequest(chatId, to)) toUsers([to]).emit("chat:removed", { chatId });
  }

  // From here on the account is gone: nobody can sign in as them, and a retry would only
  // get "User not found". So what follows can't turn that into a reported failure; each
  // step is tried and logged instead.
  await anonymiseUser(userId);
  const after = async (name: string, run: () => Promise<unknown> | unknown) => {
    try {
      await run();
    } catch (err) {
      logger.error({ err, userId, step: name }, "Cleanup after deleting an account failed");
    }
  };
  // Signed out first: the rest can wait, their sessions can't
  await after("end sessions", () => endAllSessions(userId, "account_deleted"));
  await after("disconnect", () => disconnectUser(userId));
  await after("delete keys", () => deleteAllCrypto(userId));
  await after("discard avatar", () => discardImage(user.avatarPublicId));
  // The other side of each direct chat now sees "Deleted account"
  await after("tell contacts", async () => {
    for (const chat of await findDirectChatsByUserId(userId)) await sendChatUpdate(chat);
  });
};

// ─── Moderation ───────────────────────────────────────────────────────────────

/** Bans or lifts a ban, and records who did it and why in the moderation log (S33). */
export const setBanService = async (
  admin: IUser,
  targetId: string,
  banned: boolean,
  reason: string,
): Promise<void> => {
  if (!isObjectId(targetId)) throw new ApiError(404, "User not found");
  if (admin._id.toString() === targetId) throw new ApiError(400, "You can't ban yourself");
  const target = await findUserById(targetId);
  if (!target || target.deletedAt) throw new ApiError(404, "User not found");
  if (banned && target.role === "admin") throw new ApiError(400, "Admins can't be banned");

  await setUserBanned(targetId, banned);
  await recordModeration({
    actor: admin,
    action: banned ? "user_banned" : "user_unbanned",
    targetType: "user",
    targetId,
    targetLabel: target.name,
    reason,
  });
  if (banned) {
    await endAllSessions(targetId, "banned");
    disconnectUser(targetId);
  }
};

// ─── Search ───────────────────────────────────────────────────────────────────
// By name, or by email when the whole address is typed (S22). Results carry the
// email only in that case: it's what was typed, so it tells the searcher nothing new.
// Each part of the domain excludes the dot, so there is one way to match and no backtracking.
const FULL_EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

export const searchUsersService = async (
  query: string,
  currentUserId: string,
  limit: number,
): Promise<PublicUserDTO[]> => {
  // Fetch the current user's blocked list to exclude from results
  const currentUser = await findUserByIdFull(currentUserId);
  if (!currentUser) throw new ApiError(404, "User not found");

  const blockedIds = currentUser.blockedUsers.map((id) => id.toString());

  const byEmail = FULL_EMAIL.test(query);
  const found = byEmail
    ? [await findUserByFullEmail(query, currentUserId, blockedIds)].filter((u) => u !== null)
    : await searchUsers(query, currentUserId, blockedIds, limit);

  const contacts = await contactsAmong(
    currentUserId,
    found.map((u) => u._id.toString()),
  );
  return found.map((u) =>
    toPublicUser(u, {
      presence: canSeePresence(currentUser, u, contacts.has(u._id.toString())),
      hideAvatar: !canSeeAvatar(currentUser, u),
      includeEmail: byEmail,
    }),
  );
};
