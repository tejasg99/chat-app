import { Types } from "mongoose";
import { User } from "../models/user.model.ts";
import { isObjectId } from "../utils/objectId.ts";
import type { AvatarImage, IUser, PrivacySettings, UpdateProfileInput } from "../types/index.ts";

/** The fields block, membership and privacy checks need */
export type UserGate = Pick<
  IUser,
  "_id" | "name" | "isBlocked" | "blockedUsers" | "deletedAt" | "privacy" | "e2ee" | "e2eeGroups"
>;

export const findUserGates = async (ids: string[]): Promise<UserGate[]> =>
  User.find({ _id: { $in: ids.filter(isObjectId) } })
    .select("name isBlocked blockedUsers deletedAt privacy e2ee e2eeGroups")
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

/** Records that encrypted chats are set up. False if they were already. */
export const setUserE2ee = async (id: string): Promise<boolean> =>
  !!(await User.findOneAndUpdate({ _id: id, e2ee: { $ne: true } }, { $set: { e2ee: true } })
    .lean()
    .exec());

/** Records whether all their apps can handle encrypted groups. False if nothing changed. */
export const setUserE2eeGroups = async (id: string, ready: boolean): Promise<boolean> =>
  (
    await User.updateOne(
      ready ? { _id: id, e2ee: true, e2eeGroups: { $ne: true } } : { _id: id, e2eeGroups: true },
      ready ? { $set: { e2eeGroups: true } } : { $unset: { e2eeGroups: 1 } },
    ).exec()
  ).modifiedCount === 1;

export const userHasPassword = async (id: string): Promise<boolean> =>
  !!(await User.exists({ _id: id, password: { $type: "string" } }).exec());

/** Summaries of the users someone has blocked, for the settings page */
export const findBlockedUsersOf = async (
  id: string,
): Promise<Pick<IUser, "_id" | "name" | "avatar" | "blockedUsers">[]> => {
  const user = await User.findById(id)
    .select("blockedUsers")
    .populate({ path: "blockedUsers", select: "name avatar blockedUsers" })
    .lean<{ blockedUsers: Pick<IUser, "_id" | "name" | "avatar" | "blockedUsers">[] }>()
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
        // Nothing about a deleted account is anyone's to see
        privacy: { lastSeen: "nobody", readReceipts: false, typing: false, findableByEmail: false },
        isBlocked: true,
        isOnline: false,
        lastSeen: new Date(),
        deletedAt: new Date(),
      },
      $unset: { password: 1, googleId: 1, avatarPublicId: 1, e2ee: 1, e2eeGroups: 1 },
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

/** Changes only the settings given. */
export const updateUserPrivacy = async (
  id: string,
  settings: Partial<PrivacySettings>,
): Promise<IUser | null> =>
  User.findByIdAndUpdate(
    id,
    { $set: Object.fromEntries(Object.entries(settings).map(([k, v]) => [`privacy.${k}`, v])) },
    { returnDocument: "after", runValidators: true },
  ).exec();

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
// By name, using the MongoDB text index. An email address matches only when typed
// in full, and only if its owner allows it (S22): see findUserByFullEmail.
// Both exclude:
//   - The searching user themselves
//   - Users who have been blocked by the searching user, or who blocked them
//   - Users who are system-blocked (isBlocked: true)
//   - Sensitive fields (password, refreshToken excluded by default via select:false)
const SEARCH_FIELDS = "name email avatar isOnline lastSeen privacy blockedUsers";

const findable = (currentUserId: string, blockedUserIds: string[]) => ({
  // Not themselves, nor anyone they blocked
  _id: { $nin: [currentUserId, ...blockedUserIds] },
  // ...and users who have blocked them
  blockedUsers: { $ne: currentUserId },
  // Banned and deleted accounts (deleted ones are also isBlocked)
  isBlocked: false,
  // Nobody can be found until they've proven they own their address (S11)
  emailVerified: true,
});

export const findUserByFullEmail = async (
  email: string,
  currentUserId: string,
  blockedUserIds: string[],
): Promise<IUser | null> =>
  User.findOne({
    email: email.toLowerCase(),
    ...findable(currentUserId, blockedUserIds),
    // Accounts without the setting are findable (utils/privacy.ts)
    "privacy.findableByEmail": { $ne: false },
  })
    .select(SEARCH_FIELDS)
    .lean<IUser>()
    .exec();

export const searchUsers = async (
  query: string,
  currentUserId: string,
  blockedUserIds: string[],
  limit: number,
): Promise<IUser[]> =>
  User.find(
    { $text: { $search: query }, ...findable(currentUserId, blockedUserIds) },
    // Project the text score so we can sort by relevance
    { score: { $meta: "textScore" } },
  )
    .select(SEARCH_FIELDS)
    .sort({ score: { $meta: "textScore" } })
    .limit(limit)
    .lean<IUser[]>()
    .exec();
