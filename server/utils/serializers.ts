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
  GroupInviteDTO,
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
import { photoUrl } from "./photoUrl.ts";
import {
  canSeeAvatar,
  canSeeDelivery,
  canSeePresence,
  canSeeReads,
  hasBlocked,
  privacyOf,
  type PrivacySubject,
} from "./privacy.ts";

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

/** With `viewerId`, the photo is left out for someone this person blocked (S20). */
export const toUserSummary = (raw: unknown, viewerId?: string): UserSummaryDTO => {
  if (!isPopulated(raw)) return { _id: id(raw), name: "", avatar: "" };
  const u = asLoose(raw);
  const hidden = !!viewerId && hasBlocked(u as unknown as PrivacySubject, viewerId);
  return {
    _id: id(u._id),
    name: String(u.name ?? ""),
    avatar: hidden ? "" : String(u.avatar ?? ""),
  };
};

export interface PublicUserView {
  /** They may see when this person is online and was last seen. Off unless asked for. */
  presence?: boolean;
  hideAvatar?: boolean;
  includeEmail?: boolean;
}

/** Another user, as much of them as the viewer may see (utils/privacy.ts decides). */
export const toPublicUser = (raw: unknown, view: PublicUserView = {}): PublicUserDTO => {
  const u = asLoose(raw);
  return {
    _id: id(u._id),
    name: String(u.name ?? ""),
    avatar: view.hideAvatar ? "" : String(u.avatar ?? ""),
    ...(view.presence && { isOnline: Boolean(u.isOnline), lastSeen: iso(u.lastSeen) }),
    ...(u.deletedAt ? { deleted: true } : {}),
    ...(view.includeEmail && u.email ? { email: String(u.email) } : {}),
  };
};

/** Another user's profile page, never the email. The join date is for contacts (S21). */
export const toUserProfile = (
  raw: unknown,
  view: PublicUserView & { isContact: boolean },
): UserProfileDTO => ({
  ...toPublicUser(raw, { presence: view.presence, hideAvatar: view.hideAvatar }),
  ...(view.isContact && { createdAt: iso(asLoose(raw).createdAt) }),
});

/** The signed-in user's own profile. */
export const toSelfUser = (raw: unknown, extras: { hasPassword?: boolean } = {}): SelfUserDTO => {
  const u = asLoose(raw);
  return {
    ...toPublicUser(u, { presence: true }),
    privacy: privacyOf(u as Pick<PrivacySubject, "privacy">),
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

/** Who a message is being shown to */
export interface MessageView {
  viewerId: string;
  /** They joined later and don't see anything sent before this */
  historyFrom?: Date | null;
  /** A request they haven't accepted: no photos until they do (S27) */
  withholdPhotos?: boolean;
}

/** Whether the viewer's history starts after this message. */
export const isBeforeHistory = (createdAt: unknown, historyFrom?: Date | null): boolean =>
  !!historyFrom && !!createdAt && new Date(createdAt as Date) < new Date(historyFrom);

const toReplyTo = (raw: unknown, view: MessageView): ReplyToDTO | null => {
  // populate() yields null when the parent document no longer exists
  if (!isPopulated(raw)) return null;
  const r = asLoose(raw);
  const isDeleted = Boolean(r.isDeleted);
  const hidden = isBeforeHistory(r.createdAt, view.historyFrom);
  const sender = hidden ? { _id: "", name: "" } : toUserSummary(r.sender);
  return {
    _id: id(r._id),
    // A quoted photo is only named, so there's nothing to give away in its content
    content: isDeleted || hidden || r.type === "image" ? "" : String(r.content ?? ""),
    ...(hidden && { hidden: true as const }),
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

/** A message as one person sees it: photo links, quotes and avatars differ per viewer. */
export const toMessageDTO = (raw: unknown, view: MessageView): MessageDTO => {
  const m = asLoose(raw);
  const isDeleted = Boolean(m.isDeleted);
  const image = m.image as { width?: number; height?: number } | undefined;

  const content = (): string => {
    // Deleted messages are tombstones: the content never leaves the server
    if (isDeleted) return "";
    if (m.type !== "image") return String(m.content ?? "");
    // Never where the photo is stored, only a link that is this viewer's own (S18)
    return view.withholdPhotos
      ? ""
      : photoUrl({ messageId: id(m._id), viewerId: view.viewerId, scope: "member" });
  };

  return {
    _id: id(m._id),
    chat: id(m.chat),
    sender: toUserSummary(m.sender, view.viewerId),
    content: content(),
    type: (m.type as MessageDTO["type"]) ?? "text",
    image:
      !isDeleted && m.type === "image" && image?.width && image?.height
        ? { width: image.width, height: image.height }
        : null,
    replyTo: toReplyTo(m.replyTo, view),
    reactions: isDeleted ? [] : toReactionDTOs(m.reactions),
    isDeleted,
    editedAt: !isDeleted && m.editedAt ? iso(m.editedAt) : null,
    system: m.type === "system" ? toSystemInfo(m.system) : null,
    clientId: typeof m.clientId === "string" ? m.clientId : null,
    createdAt: iso(m.createdAt),
    updatedAt: iso(m.updatedAt),
  };
};

// ─── Group invites ────────────────────────────────────────────────────────────

/** `raw` is a group with `invites.by` populated, seen by someone who is invited. */
export const toGroupInviteDTO = (raw: unknown, viewerId: string): GroupInviteDTO | null => {
  const c = asLoose(raw);
  const invites = (Array.isArray(c.invites) ? c.invites : []).map(asLoose);
  const invite = invites.find((i) => id(i.user) === viewerId);
  if (!invite) return null;
  return {
    chatId: id(c._id),
    name: String(c.name ?? ""),
    avatar: String(c.avatar ?? ""),
    memberCount: Array.isArray(c.members) ? c.members.length : 0,
    invitedBy: toUserSummary(invite.by, viewerId),
    at: iso(invite.at),
  };
};

// ─── Chats ────────────────────────────────────────────────────────────────────

const isoOrNull = (value: unknown): string | null => (value ? iso(value) : null);

export interface ChatView {
  viewerId: string;
  /** Member state documents for this chat (others are ignored) */
  readStates?: unknown[];
  unreadCount?: number;
}

/** Messages someone can send before their request is accepted (S27) */
export const MAX_REQUEST_MESSAGES = 3;

/**
 * A chat as one of its members sees it. Members need `privacy` and `blockedUsers`
 * populated: they decide what the viewer gets, and never leave the server.
 */
export const toChatDTO = (raw: unknown, view: ChatView): ChatDTO => {
  const c = asLoose(raw);
  const { viewerId } = view;
  const chatId = id(c._id);
  const members = (Array.isArray(c.members) ? c.members : []).filter(isPopulated).map(asLoose);
  const people = new Map(members.map((m) => [id(m._id), m as unknown as PrivacySubject]));
  const viewer: PrivacySubject = people.get(viewerId) ?? { _id: viewerId };

  const pending = c.request ? asLoose(c.request) : null;
  const request = !pending ? null : id(pending.to) === viewerId ? "incoming" : "outgoing";
  const admins = Array.isArray(c.admins) ? c.admins.map(id) : [];
  const other = c.type === "direct" ? members.find((m) => id(m._id) !== viewerId) : undefined;

  const states = (view.readStates ?? [])
    .map(asLoose)
    // Only this chat's current members
    .filter((r) => id(r.chat) === chatId && people.has(id(r.user)));
  const own = states.find((r) => id(r.user) === viewerId);
  const historyFrom = own?.historyFrom as Date | undefined;

  const toReadState = (r: Loose): ReadStateDTO => {
    const user = id(r.user);
    const subject = people.get(user)!;
    // Nothing is shared either way until a request is accepted
    const shared = !request || user === viewerId;
    return {
      user,
      ...(shared && canSeeReads(viewer, subject) && { lastReadAt: isoOrNull(r.lastReadAt) }),
      ...(shared &&
        canSeeDelivery(viewer, subject) && { lastDeliveredAt: isoOrNull(r.lastDeliveredAt) }),
    };
  };

  const last = isPopulated(c.lastMessage) ? asLoose(c.lastMessage) : null;
  const lastVisible = last && !isBeforeHistory(last.createdAt, historyFrom);

  return {
    _id: chatId,
    type: (c.type as ChatDTO["type"]) ?? "direct",
    name: c.name ? String(c.name) : undefined,
    avatar: String(c.avatar ?? ""),
    members: members.map((member) => {
      const subject = member as unknown as PrivacySubject;
      return toPublicUser(member, {
        presence:
          id(member._id) === viewerId || (!request && canSeePresence(viewer, subject, true)),
        hideAvatar: !canSeeAvatar(viewer, subject),
      });
    }),
    admins,
    lastMessage: lastVisible
      ? toMessageDTO(last, { viewerId, historyFrom, withholdPhotos: request === "incoming" })
      : null,
    createdBy: id(c.createdBy),
    isActive: c.isActive !== false,
    readStates: states.map(toReadState),
    ...(view.unreadCount !== undefined && { unreadCount: view.unreadCount }),
    ...(other && { blockedByOther: hasBlocked(other as unknown as PrivacySubject, viewerId) }),
    request,
    ...(request === "outgoing" && {
      requestMessagesLeft: Math.max(0, MAX_REQUEST_MESSAGES - Number(pending!.count ?? 0)),
    }),
    ...(c.type === "group" && { hideHistory: c.hideHistory !== false }),
    ...(c.type === "group" &&
      admins.includes(viewerId) && {
        invited: (Array.isArray(c.invites) ? c.invites : []).map((i) =>
          toUserSummary(asLoose(i).user, viewerId),
        ),
      }),
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  };
};
