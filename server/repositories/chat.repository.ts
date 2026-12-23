import type { PopulateOptions, Types } from "mongoose";
import { Chat, directKeyFor } from "../models/chat.model.ts";
import { MESSAGE_POPULATE } from "./message.repository.ts";
import type { AvatarImage, IChat, StoredPhoto } from "../types/index.ts";

// Members and the last message in the same shape as a fetched message, so the
// chat list can render previews and reply banners. `privacy` and `blockedUsers`
// decide what each viewer gets and are never sent (utils/serializers.ts).
const CHAT_POPULATE: PopulateOptions[] = [
  {
    path: "members",
    select: "name avatar isOnline lastSeen deletedAt privacy blockedUsers e2ee e2eeGroups",
  },
  { path: "lastMessage", populate: MESSAGE_POPULATE },
  { path: "invites.user", select: "name avatar blockedUsers e2ee e2eeGroups" },
];

/** Direct chats waiting to be accepted don't make two people contacts (S27) */
const ACCEPTED = { request: { $exists: false } };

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
  "type name avatar members admins lastMessage createdBy isActive createdAt updatedAt " +
  "request invites hideHistory disappearAfter encryptedAt epoch profile";

/**
 * A user's active chats, newest activity first. Uses the
 * { members, isActive, updatedAt } index. With `limit`, returns one page;
 * pass the last chat's updatedAt as `before` for the next one.
 */
export const findChatsByUserId = async (
  userId: string,
  {
    limit,
    before,
    hidden = [],
  }: {
    limit?: number;
    before?: Date;
    /** Chats they deleted, left out until a new message brings them back */
    hidden?: string[];
  } = {},
): Promise<IChat[]> => {
  const query = Chat.find({
    members: userId,
    isActive: true,
    ...(hidden.length > 0 && { _id: { $nin: hidden } }),
    // Someone who only opened a chat, or whose request was deleted, isn't shown
    $nor: [
      {
        "request.to": userId,
        $or: [{ "request.count": 0 }, { "request.declinedAt": { $exists: true } }],
      },
    ],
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

/** Everyone who shares at least one active, accepted chat with the user (not the user). */
export const findContactIds = async (userId: string): Promise<string[]> => {
  const ids: Types.ObjectId[] = await Chat.distinct("members", {
    members: userId,
    isActive: true,
    ...ACCEPTED,
  }).exec();
  return ids.map(String).filter((id) => id !== userId);
};

/** The ones among `ids` who are contacts of the user. */
export const contactsAmong = async (userId: string, ids: string[]): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();
  const chats = await Chat.find({
    $and: [{ members: userId }, { members: { $in: ids } }],
    isActive: true,
    ...ACCEPTED,
  })
    .select("members")
    .lean<{ members: Types.ObjectId[] }[]>()
    .exec();
  const shared = new Set(chats.flatMap((c) => c.members.map(String)));
  return new Set(ids.filter((id) => id !== userId && shared.has(id)));
};

export const areContacts = async (a: string, b: string): Promise<boolean> =>
  (await contactsAmong(a, [b])).has(b);

/** What deciding who gets an event takes, for active chats */
export type ChatGate = Pick<
  IChat,
  "_id" | "type" | "members" | "admins" | "request" | "disappearAfter" | "encryptedAt" | "epoch"
>;

export const findChatGates = async (chatIds: string[]): Promise<ChatGate[]> =>
  Chat.find({ _id: { $in: chatIds }, isActive: true })
    .select("type members admins request disappearAfter encryptedAt epoch")
    .lean<ChatGate[]>()
    .exec();

/** Active chats both people are in, populated like the chat list. */
export const findSharedChats = async (a: string, b: string): Promise<IChat[]> =>
  Chat.find({ members: { $all: [a, b] }, isActive: true })
    .populate(CHAT_POPULATE)
    .lean<IChat[]>()
    .exec();

// ─── Message requests (S27) ───────────────────────────────────────────────────

/**
 * Counts one more message towards a pending request, unless `max` are sent already.
 * Returns the new count, or null when the limit is reached or it isn't pending any more.
 */
export const countRequestMessage = async (
  chatId: string,
  fromId: string,
  max: number,
): Promise<number | null> => {
  const chat = await Chat.findOneAndUpdate(
    { _id: chatId, "request.from": fromId, "request.count": { $lt: max } },
    { $inc: { "request.count": 1 } },
    { returnDocument: "after", timestamps: false },
  )
    .select("request")
    .lean<Pick<IChat, "request">>()
    .exec();
  return chat?.request?.count ?? null;
};

/** Takes one back, for a message that couldn't be saved. */
export const uncountRequestMessage = async (chatId: string): Promise<void> => {
  await Chat.updateOne(
    { _id: chatId, "request.count": { $gt: 0 } },
    { $inc: { "request.count": -1 } },
    { timestamps: false },
  ).exec();
};

/** Turns the request into an ordinary chat. Null if `userId` has none to accept here. */
export const acceptRequest = async (chatId: string, userId: string): Promise<IChat | null> =>
  Chat.findOneAndUpdate(
    { _id: chatId, isActive: true, "request.to": userId },
    { $unset: { request: 1 } },
    { returnDocument: "after", timestamps: false },
  )
    .populate(CHAT_POPULATE)
    .lean<IChat>()
    .exec();

/** Hides the request from the person it was for. False if there was none to hide. */
export const declineRequest = async (chatId: string, userId: string): Promise<boolean> => {
  const result = await Chat.updateOne(
    { _id: chatId, "request.to": userId, "request.declinedAt": { $exists: false } },
    { $set: { "request.declinedAt": new Date() } },
    { timestamps: false },
  ).exec();
  return result.modifiedCount === 1;
};

/** Pending requests from `fromId`, only those to `toId` when given. */
export const findRequestsFrom = async (
  fromId: string,
  toId?: string,
): Promise<{ chatId: string; to: string }[]> => {
  const chats = await Chat.find({
    members: fromId,
    isActive: true,
    "request.from": fromId,
    ...(toId && { "request.to": toId }),
  })
    .select("request")
    .lean<Pick<IChat, "_id" | "request">[]>()
    .exec();
  return chats.map((c) => ({ chatId: c._id.toString(), to: c.request!.to.toString() }));
};

// ─── Group invites (S27) ──────────────────────────────────────────────────────

const withInviters = { path: "invites.by", select: "name avatar blockedUsers" };

/** Groups the user is invited to, newest group first, with who invited them. */
export const findGroupsInvitingUser = async (userId: string): Promise<IChat[]> =>
  Chat.find({ "invites.user": userId, isActive: true })
    .select("name avatar members invites profile")
    .populate(withInviters)
    .sort({ _id: -1 })
    .lean<IChat[]>()
    .exec();

/** Adds invites, skipping anyone who has one or is a member. Returns the group. */
export const addGroupInvites = async (
  chatId: string,
  userIds: string[],
  byId: string,
): Promise<void> => {
  const at = new Date();
  for (const user of userIds) {
    await Chat.updateOne(
      { _id: chatId, "invites.user": { $ne: user }, members: { $ne: user } },
      { $push: { invites: { user, by: byId, at } } },
    ).exec();
  }
};

/** Swaps the user's invite for membership. Null if they weren't invited. */
export const acceptGroupInvite = async (chatId: string, userId: string): Promise<IChat | null> =>
  Chat.findOneAndUpdate(
    { _id: chatId, isActive: true, "invites.user": userId },
    { $pull: { invites: { user: userId } }, $addToSet: { members: userId } },
    { returnDocument: "after" },
  )
    .populate(CHAT_POPULATE)
    .lean<IChat>()
    .exec();

/** Null if they weren't invited. */
export const removeGroupInvite = async (chatId: string, userId: string): Promise<IChat | null> =>
  Chat.findOneAndUpdate(
    { _id: chatId, "invites.user": userId },
    { $pull: { invites: { user: userId } } },
    { returnDocument: "after", timestamps: false },
  )
    .populate(CHAT_POPULATE)
    .lean<IChat>()
    .exec();

/** Invites to `user`, by `by`, or both. */
export const findGroupInvites = async (match: {
  user?: string;
  by?: string;
}): Promise<{ chatId: string; user: string }[]> => {
  const chats = await Chat.find({ invites: { $elemMatch: match } })
    .select("invites")
    .lean<Pick<IChat, "_id" | "invites">[]>()
    .exec();
  return chats.flatMap((c) =>
    (c.invites ?? [])
      .filter(
        (i) =>
          (!match.user || i.user.toString() === match.user) &&
          (!match.by || i.by.toString() === match.by),
      )
      .map((i) => ({ chatId: c._id.toString(), user: i.user.toString() })),
  );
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
    {
      $addToSet: { members: { $each: memberIds } },
      $pull: { invites: { user: { $in: memberIds } } },
    },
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

/** Sets the disappearing-message timer; 0 turns it off. Returns the chat populated. */
export const setChatTimer = async (chatId: string, seconds: number): Promise<IChat | null> =>
  Chat.findOneAndUpdate(
    { _id: chatId, isActive: true },
    seconds > 0 ? { $set: { disappearAfter: seconds } } : { $unset: { disappearAfter: 1 } },
    { returnDocument: "after", timestamps: false },
  )
    .populate(CHAT_POPULATE)
    .lean<IChat>()
    .exec();

// ─── Encrypted chats (M15) ────────────────────────────────────────────────────

/**
 * Turns encryption on, for good. Null if it's on already. A group's readable name and
 * photo go: they're in its encrypted profile now, and who joins sees nothing older anyway.
 */
export const setChatEncrypted = async (chatId: string): Promise<IChat | null> =>
  Chat.findOneAndUpdate(
    { _id: chatId, isActive: true, encryptedAt: { $exists: false } },
    {
      $set: { encryptedAt: new Date(), avatar: "" },
      $unset: { name: 1, avatarPublicId: 1, hideHistory: 1 },
    },
    { returnDocument: "after", timestamps: false },
  )
    .populate(CHAT_POPULATE)
    .lean<IChat>()
    .exec();

/**
 * Everyone the user swaps keys with: people in a chat with them (requests included), and
 * between a group's admins and the people it invites, who can read its name already.
 */
export const findKeyPartnerIds = async (userId: string): Promise<string[]> => {
  const ids: Types.ObjectId[][] = await Promise.all([
    Chat.distinct("members", { members: userId, isActive: true }).exec(),
    Chat.distinct("invites.user", { admins: userId, isActive: true }).exec(),
    Chat.distinct("admins", { "invites.user": userId, isActive: true }).exec(),
  ]);
  return [...new Set(ids.flat().map(String))].filter((id) => id !== userId);
};

/** The ones who should hear at once that this person's keys changed: not every plain group. */
export const findKeyListenerIds = async (userId: string): Promise<string[]> => {
  const ids: Types.ObjectId[] = await Chat.distinct("members", {
    members: userId,
    isActive: true,
    $or: [{ type: "direct" }, { encryptedAt: { $exists: true } }],
  }).exec();
  return ids.map(String).filter((id) => id !== userId);
};

/** People in an encrypted group with the user, or invited to one they run. */
export const findEncryptedGroupPeople = async (userId: string): Promise<Set<string>> => {
  const encrypted = { type: "group" as const, isActive: true, encryptedAt: { $exists: true } };
  const ids: Types.ObjectId[][] = await Promise.all([
    Chat.distinct("members", { members: userId, ...encrypted }).exec(),
    Chat.distinct("invites.user", { admins: userId, ...encrypted }).exec(),
  ]);
  return new Set(ids.flat().map(String));
};

/** Groups that aren't encrypted with this person in them or invited, populated. */
export const findPlainGroupsOf = async (userId: string): Promise<IChat[]> =>
  Chat.find({
    $or: [{ members: userId }, { "invites.user": userId }],
    type: "group",
    isActive: true,
    encryptedAt: { $exists: false },
  })
    .populate(CHAT_POPULATE)
    .lean<IChat[]>()
    .exec();

/**
 * Points an encrypted group at a newly signed member list, and its profile if that changed.
 * Never back to an older one. `image` null takes the photo away. Returns the group as it was.
 */
export const setGroupEpoch = async (
  chatId: string,
  epoch: number,
  profile?: { ciphertext: string; by: string; image?: StoredPhoto | null },
): Promise<IChat | null> =>
  Chat.findOneAndUpdate(
    { _id: chatId, $or: [{ epoch: { $exists: false } }, { epoch: { $lt: epoch } }] },
    {
      $set: {
        epoch,
        ...(profile && { "profile.ciphertext": profile.ciphertext, "profile.by": profile.by }),
        ...(profile?.image && { "profile.image": profile.image }),
      },
      ...(profile?.image === null && { $unset: { "profile.image": 1 } }),
    },
    { returnDocument: "before", timestamps: false },
  )
    .lean<IChat>()
    .exec();

/** Accepted encrypted chats, most recently used first. */
export const findEncryptedChatIds = async (userId: string, limit: number): Promise<string[]> => {
  const chats = await Chat.find({
    members: userId,
    isActive: true,
    encryptedAt: { $exists: true },
    ...ACCEPTED,
  })
    .sort({ updatedAt: -1 })
    .limit(limit)
    .select("_id")
    .lean<{ _id: Types.ObjectId }[]>()
    .exec();
  return chats.map((c) => c._id.toString());
};

/**
 * Points chat.lastMessage at another message, or none (the sweeper, before it deletes
 * the one it pointed at), without moving the chat in anyone's list.
 */
export const repointLastMessage = async (
  chatId: string,
  newestId: string | null,
): Promise<void> => {
  await Chat.updateOne(
    { _id: chatId },
    newestId ? { $set: { lastMessage: newestId } } : { $set: { lastMessage: null } },
    { timestamps: false },
  ).exec();
};

export const updateGroupSettings = async (
  chatId: string,
  settings: { name?: string; hideHistory?: boolean },
): Promise<IChat | null> => updateGroup(chatId, { $set: settings });

export const addGroupAdmin = async (chatId: string, memberId: string): Promise<IChat | null> =>
  updateGroup(chatId, { $addToSet: { admins: memberId } });

export const removeGroupAdmin = async (chatId: string, memberId: string): Promise<IChat | null> =>
  updateGroup(chatId, { $pull: { admins: memberId } });

/** An empty group is closed rather than deleted, so its history stays intact. */
export const deactivateChat = async (chatId: string): Promise<void> => {
  await Chat.updateOne(
    { _id: chatId },
    { $set: { isActive: false }, $unset: { invites: 1 } },
  ).exec();
};
