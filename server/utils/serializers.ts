// ─── DTO serializers ──────────────────────────────────────────────────────────
// Every REST response and socket payload that carries a user, message or chat
// goes through one of these. They whitelist fields (so secrets like password,
// refreshToken or googleId can never leak), turn ObjectIds into strings and
// always use `_id`.
//
// Inputs may be Mongoose documents, lean objects or JSON from the Redis cache,
// so each serializer reads fields defensively.

import type {
  ChatDTO,
  MessageDTO,
  PublicUserDTO,
  ReactionDTO,
  ReadStateDTO,
  ReplyToDTO,
  SelfUserDTO,
  SystemInfoDTO,
  UserProfileDTO,
  UserSummaryDTO,
} from "../types/index.ts";

type Loose = Record<string, unknown>;

const id = (value: unknown): string => {
  if (value && typeof value === "object" && "_id" in value) return String((value as Loose)._id);
  return String(value);
};

const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : value ? String(value) : "";

/** True when a ref has been populated (an object with more than just an id). */
const isPopulated = (value: unknown): value is Loose =>
  !!value && typeof value === "object" && !(value instanceof Date) && "_id" in value;

const asLoose = (value: unknown): Loose => {
  if (value && typeof value === "object" && "toObject" in value) {
    return (value as { toObject: () => Loose }).toObject();
  }
  return (value ?? {}) as Loose;
};

// ─── Users ────────────────────────────────────────────────────────────────────

export const toUserSummary = (raw: unknown): UserSummaryDTO => {
  if (!isPopulated(raw)) return { _id: id(raw), name: "", avatar: "" };
  const u = asLoose(raw);
  return { _id: id(u._id), name: String(u.name ?? ""), avatar: String(u.avatar ?? "") };
};

/** What any signed-in user may see about another user. */
export const toPublicUser = (
  raw: unknown,
  opts: { includeEmail?: boolean } = {},
): PublicUserDTO => {
  const u = asLoose(raw);
  return {
    _id: id(u._id),
    name: String(u.name ?? ""),
    avatar: String(u.avatar ?? ""),
    isOnline: Boolean(u.isOnline),
    lastSeen: iso(u.lastSeen),
    ...(u.deletedAt ? { deleted: true } : {}),
    ...(opts.includeEmail && u.email ? { email: String(u.email) } : {}),
  };
};

/** Another user's profile page: public fields and join date, never the email. */
export const toUserProfile = (raw: unknown): UserProfileDTO => ({
  ...toPublicUser(raw),
  createdAt: iso(asLoose(raw).createdAt),
});

/** The signed-in user's own profile. */
export const toSelfUser = (raw: unknown, extras: { hasPassword?: boolean } = {}): SelfUserDTO => {
  const u = asLoose(raw);
  return {
    ...toPublicUser(u),
    email: String(u.email ?? ""),
    emailVerified: u.emailVerified === true,
    role: (u.role as SelfUserDTO["role"]) ?? "user",
    twoFactorEnabled: u.twoFactorEnabled === true,
    blockedUsers: Array.isArray(u.blockedUsers) ? u.blockedUsers.map(id) : [],
    ...(extras.hasPassword !== undefined && { hasPassword: extras.hasPassword }),
    createdAt: iso(u.createdAt),
    updatedAt: iso(u.updatedAt),
  };
};

// ─── Messages ─────────────────────────────────────────────────────────────────

export const toReactionDTOs = (reactions: unknown): ReactionDTO[] =>
  Array.isArray(reactions)
    ? reactions.map((r) => {
        const reaction = asLoose(r);
        return {
          emoji: String(reaction.emoji),
          reactedBy: Array.isArray(reaction.reactedBy) ? reaction.reactedBy.map(id) : [],
        };
      })
    : [];

const toReplyTo = (raw: unknown): ReplyToDTO | null => {
  // populate() yields null when the parent document no longer exists
  if (!isPopulated(raw)) return null;
  const r = asLoose(raw);
  const isDeleted = Boolean(r.isDeleted);
  const sender = toUserSummary(r.sender);
  return {
    _id: id(r._id),
    content: isDeleted ? "" : String(r.content ?? ""),
    type: (r.type as ReplyToDTO["type"]) ?? "text",
    isDeleted,
    sender: { _id: sender._id, name: sender.name },
  };
};

const toSystemUser = (raw: unknown): { _id: string; name: string } => {
  const u = asLoose(raw);
  return { _id: id(u.user), name: String(u.name ?? "") };
};

const toSystemInfo = (raw: unknown): SystemInfoDTO | null => {
  if (!raw || typeof raw !== "object") return null;
  const s = asLoose(raw);
  if (!s.event) return null;
  return {
    event: s.event as SystemInfoDTO["event"],
    actor: toSystemUser(s.actor),
    targets: Array.isArray(s.targets) ? s.targets.map(toSystemUser) : [],
    value: s.value ? String(s.value) : null,
  };
};

export const toMessageDTO = (raw: unknown): MessageDTO => {
  const m = asLoose(raw);
  const isDeleted = Boolean(m.isDeleted);
  const image = m.image as { width?: number; height?: number } | undefined;

  return {
    _id: id(m._id),
    chat: id(m.chat),
    sender: toUserSummary(m.sender),
    // Deleted messages are tombstones: the content never leaves the server
    content: isDeleted ? "" : String(m.content ?? ""),
    type: (m.type as MessageDTO["type"]) ?? "text",
    image:
      !isDeleted && m.type === "image" && image?.width && image?.height
        ? { width: image.width, height: image.height }
        : null,
    replyTo: toReplyTo(m.replyTo),
    reactions: isDeleted ? [] : toReactionDTOs(m.reactions),
    isDeleted,
    editedAt: !isDeleted && m.editedAt ? iso(m.editedAt) : null,
    system: m.type === "system" ? toSystemInfo(m.system) : null,
    clientId: typeof m.clientId === "string" ? m.clientId : null,
    createdAt: iso(m.createdAt),
    updatedAt: iso(m.updatedAt),
  };
};

// ─── Chats ────────────────────────────────────────────────────────────────────

const isoOrNull = (value: unknown): string | null => (value ? iso(value) : null);

export const toReadStateDTO = (raw: unknown): ReadStateDTO => {
  const r = asLoose(raw);
  return {
    user: id(r.user),
    lastReadAt: isoOrNull(r.lastReadAt),
    lastDeliveredAt: isoOrNull(r.lastDeliveredAt),
  };
};

export interface ChatDTOExtras {
  /** Member state documents for this chat (others are ignored) */
  readStates?: unknown[];
  unreadCount?: number;
  blockedByOther?: boolean;
}

export const toChatDTO = (raw: unknown, extras: ChatDTOExtras = {}): ChatDTO => {
  const c = asLoose(raw);
  const chatId = id(c._id);
  const memberIds = new Set((Array.isArray(c.members) ? c.members : []).map(id));
  const members = Array.isArray(c.members) ? c.members : [];
  return {
    _id: chatId,
    type: (c.type as ChatDTO["type"]) ?? "direct",
    name: c.name ? String(c.name) : undefined,
    avatar: String(c.avatar ?? ""),
    members: members.filter(isPopulated).map((member) => toPublicUser(member)),
    admins: Array.isArray(c.admins) ? c.admins.map(id) : [],
    lastMessage: isPopulated(c.lastMessage) ? toMessageDTO(c.lastMessage) : null,
    createdBy: id(c.createdBy),
    isActive: c.isActive !== false,
    readStates: (extras.readStates ?? [])
      .map(asLoose)
      // Only this chat's current members
      .filter((r) => id(r.chat) === chatId && memberIds.has(id(r.user)))
      .map(toReadStateDTO),
    ...(extras.unreadCount !== undefined && { unreadCount: extras.unreadCount }),
    ...(extras.blockedByOther !== undefined && { blockedByOther: extras.blockedByOther }),
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  };
};
