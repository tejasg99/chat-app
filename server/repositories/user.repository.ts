import { Types } from "mongoose";
import { User } from "../models/user.model.ts";
import { isObjectId } from "../utils/objectId.ts";
import type { AvatarImage, IUser, UpdateProfileInput } from "../types/index.ts";

/** The fields block and membership checks need */
export type UserGate = Pick<IUser, "_id" | "name" | "isBlocked" | "blockedUsers" | "deletedAt">;

export const findUserGates = async (ids: string[]): Promise<UserGate[]> =>
  User.find({ _id: { $in: ids.filter(isObjectId) } })
    .select("name isBlocked blockedUsers deletedAt")
    .lean<UserGate[]>()
    .exec();

/** Names of the given users, by id. */
export const findUserNames = async (ids: string[]): Promise<Map<string, string>> => {
  const users = await User.find({ _id: { $in: ids } })
    .select("name")
    .lean<{ _id: Types.ObjectId; name: string }[]>()
    .exec();
  return new Map(users.map((u) => [u._id.toString(), u.name]));
};

/** Ids of the users who have `userId` on their block list. */
export const findUserIdsBlocking = async (userId: string): Promise<string[]> => {
  const ids: Types.ObjectId[] = await User.distinct("_id", { blockedUsers: userId }).exec();
  return ids.map(String);
};

export const userHasPassword = async (id: string): Promise<boolean> =>
  !!(await User.exists({ _id: id, password: { $type: "string" } }).exec());

/** Summaries of the users someone has blocked, for the settings page */
export const findBlockedUsersOf = async (
  id: string,
): Promise<Pick<IUser, "_id" | "name" | "avatar">[]> => {
  const user = await User.findById(id)
    .select("blockedUsers")
    .populate({ path: "blockedUsers", select: "name avatar" })
    .lean<{ blockedUsers: Pick<IUser, "_id" | "name" | "avatar">[] }>()
    .exec();
  return user?.blockedUsers ?? [];
};

/** Bans or unbans an account (moderation). */
export const setUserBanned = async (id: string, banned: boolean): Promise<IUser | null> =>
  User.findByIdAndUpdate(
    id,
    { isBlocked: banned, ...(banned && { isOnline: false }) },
    { returnDocument: "after" },
  )
    .lean<IUser>()
    .exec();

/**
 * Deletes an account by anonymising it: messages keep a sender, but nothing
 * identifies the person and nobody can sign in as them. The email is freed.
 */
export const anonymiseUser = async (id: string): Promise<void> => {
  await User.updateOne(
    { _id: id },
    {
      $set: {
        name: "Deleted account",
        email: `deleted-${id}@deleted.invalid`,
        avatar: "",
        emailVerified: false,
        blockedUsers: [],
        isBlocked: true,
        isOnline: false,
        lastSeen: new Date(),
        deletedAt: new Date(),
      },
      $unset: { password: 1, googleId: 1, avatarPublicId: 1 },
    },
  ).exec();
};

export const findUserByIdFull = async (id: string): Promise<IUser | null> =>
  User.findById(id).exec();

export const updateUserById = async (
  id: string,
  update: UpdateProfileInput,
): Promise<IUser | null> =>
  User.findByIdAndUpdate(id, update, { returnDocument: "after", runValidators: true }).exec();

/**
 * Points the profile at a newly uploaded avatar. Returns the user as they were
 * before, so the caller deletes the exact file this write replaced, even when
 * two uploads race.
 */
export const replaceUserAvatar = async (id: string, image: AvatarImage): Promise<IUser | null> =>
  User.findByIdAndUpdate(
    id,
    { avatar: image.url, avatarPublicId: image.publicId },
    { returnDocument: "before" },
  )
    .lean<IUser>()
    .exec();

export const setUserOnlineStatus = async (
  userId: string,
  isOnline: boolean,
  lastSeen: Date = new Date(),
): Promise<void> => {
  await User.findByIdAndUpdate(userId, {
    isOnline,
    ...(!isOnline && { lastSeen }),
  }).exec();
};

export const blockUser = async (userId: string, targetId: string): Promise<void> => {
  await User.findByIdAndUpdate(userId, {
    $addToSet: { blockedUsers: targetId },
  }).exec();
};

export const unblockUser = async (userId: string, targetId: string): Promise<void> => {
  await User.findByIdAndUpdate(userId, {
    $pull: { blockedUsers: targetId },
  }).exec();
};

// ─── User Search ──────────────────────────────────────────────────────────────
// Searches name + email using MongoDB text index
// Excludes:
//   - The searching user themselves
//   - Users who have been blocked by the searching user, or who blocked them
//   - Users who are system-blocked (isBlocked: true)
//   - Sensitive fields (password, refreshToken excluded by default via select:false)
export const searchUsers = async (
  query: string,
  currentUserId: string,
  blockedUserIds: string[],
  limit: number,
): Promise<IUser[]> =>
  User.find(
    {
      $text: { $search: query },
      _id: {
        $ne: currentUserId,
        // Exclude users the current user has blocked
        ...(blockedUserIds.length > 0 && { $nin: blockedUserIds }),
      },
      // ...and users who have blocked them
      blockedUsers: { $ne: currentUserId },
      // Banned and deleted accounts (deleted ones are also isBlocked)
      isBlocked: false,
      // Nobody can be found until they've proven they own their address (S11)
      emailVerified: true,
    },
    // Project the text score so we can sort by relevance
    { score: { $meta: "textScore" } },
  )
    .select("name email avatar isOnline lastSeen")
    .sort({ score: { $meta: "textScore" } })
    .limit(limit)
    .lean<IUser[]>()
    .exec();
