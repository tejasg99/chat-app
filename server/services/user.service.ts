import bcrypt from "bcrypt";
import { Types } from "mongoose";
import { ApiError } from "../utils/ApiError.ts";
import {
  findUserByIdFull,
  replaceUserAvatar,
  updateUserById,
  setUserOnlineStatus,
  blockUser,
  unblockUser,
  searchUsers,
  findBlockedUsersOf,
  anonymiseUser,
  setUserBanned,
} from "../repositories/user.repository.ts";
import { findUserById, findUserByIdWithPassword } from "../repositories/auth.repository.ts";
import { findDirectChatsByUserId, findGroupIdsByUserId } from "../repositories/chat.repository.ts";
import { getCache, setCache, CACHE_TTL, userProfileCacheKey } from "../config/redis.ts";
import { refreshDirectChatFor, removeMemberService } from "./chat.service.ts";
import { endAllSessions } from "./session.service.ts";
import { disconnectUser, toChat, toUsers } from "../sockets/realtime.ts";
import { toChatDTO, toUserSummary } from "../utils/serializers.ts";
import { logger } from "../utils/logger.ts";
import { discardImage } from "./upload.service.ts";
import { recordModeration } from "./moderationLog.service.ts";
import type { AvatarImage, IUser, UpdateProfileInput, UserSummaryDTO } from "../types/index.ts";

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

/** After a block list changes: the blocker's tabs, and both sides' direct chat. */
const announceBlockChange = async (userId: string, targetId: string): Promise<string[]> => {
  const user = await findUserById(userId);
  const blockedUsers = (user?.blockedUsers ?? []).map(String);
  toUsers([userId]).emit("user:blocks", { blockedUsers });
  await refreshDirectChatFor(userId, targetId);
  return blockedUsers;
};

export const blockUserService = async (userId: string, targetId: string): Promise<string[]> => {
  if (userId === targetId) throw new ApiError(400, "Cannot block yourself");

  if (!Types.ObjectId.isValid(targetId)) throw new ApiError(404, "User to block not found");
  const target = await findUserById(targetId);
  if (!target) throw new ApiError(404, "User to block not found");

  await blockUser(userId, targetId);
  return announceBlockChange(userId, targetId);
};

export const unblockUserService = async (userId: string, targetId: string): Promise<string[]> => {
  if (!Types.ObjectId.isValid(targetId)) throw new ApiError(404, "User not found");
  await unblockUser(userId, targetId);
  return announceBlockChange(userId, targetId);
};

export const getBlockedUsersService = async (userId: string): Promise<UserSummaryDTO[]> =>
  (await findBlockedUsersOf(userId)).map(toUserSummary);

// ─── Delete account ───────────────────────────────────────────────────────────
// Leaves every group (so admin hand-over and "X left" happen as usual),
// anonymises the user, ends every session and drops their sockets. Their
// messages stay, from "Deleted account". Accounts with a password must
// confirm it.

export const deleteAccountService = async (userId: string, password?: string): Promise<void> => {
  const user = await findUserByIdWithPassword(userId);
  if (!user || user.deletedAt) throw new ApiError(404, "User not found");
  if (user.password) {
    if (!password) throw new ApiError(400, "Enter your password to delete your account");
    if (!(await bcrypt.compare(password, user.password))) {
      throw new ApiError(401, "Password is incorrect");
    }
  }

  for (const chatId of await findGroupIdsByUserId(userId)) {
    try {
      await removeMemberService(chatId, userId, userId);
    } catch (err) {
      logger.warn({ err, chatId, userId }, "Leaving group during account deletion failed");
    }
  }

  await anonymiseUser(userId);
  await discardImage(user.avatarPublicId);
  await endAllSessions(userId, "account_deleted");
  disconnectUser(userId);

  // The other side of each direct chat now sees "Deleted account"
  for (const chat of await findDirectChatsByUserId(userId)) {
    toChat(chat._id.toString()).emit("chat:updated", toChatDTO(chat));
  }
};

// ─── Moderation ───────────────────────────────────────────────────────────────

/** Bans or lifts a ban, and records who did it and why in the moderation log (S33). */
export const setBanService = async (
  admin: IUser,
  targetId: string,
  banned: boolean,
  reason: string,
): Promise<void> => {
  if (!Types.ObjectId.isValid(targetId)) throw new ApiError(404, "User not found");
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
export const searchUsersService = async (
  query: string,
  currentUserId: string,
  limit: number,
): Promise<IUser[]> => {
  // Fetch the current user's blocked list to exclude from results
  const currentUser = await findUserByIdFull(currentUserId);
  if (!currentUser) throw new ApiError(404, "User not found");

  const blockedIds = currentUser.blockedUsers.map((id) => id.toString());

  return searchUsers(query, currentUserId, blockedIds, limit);
};
