import type { PrivacyAudience, PrivacySettings } from "../types/index.ts";

/*
 * Who may see and reach whom (S20, S21, S27). Pure rules: services load the people
 * and ask here, so REST and sockets can't disagree.
 *
 * A "contact" is someone you share an active chat with. A message request that
 * hasn't been accepted doesn't count, or writing to someone would be a way in.
 */

export const PRIVACY_AUDIENCES = ["everyone", "contacts", "nobody"] as const;

export const DEFAULT_PRIVACY: PrivacySettings = {
  lastSeen: "contacts",
  readReceipts: true,
  typing: true,
  // Strangers can write, but it lands in Requests
  messages: "everyone",
  // Strangers can only invite
  groups: "contacts",
  findableByEmail: true,
  defaultTimer: 0,
};

/** The user fields the rules need */
export interface PrivacySubject {
  _id: unknown;
  privacy?: Partial<PrivacySettings> | null;
  blockedUsers?: unknown[];
}

export const privacyOf = (user: Pick<PrivacySubject, "privacy"> | undefined): PrivacySettings => {
  const set = user?.privacy ?? {};
  const pick = <K extends keyof PrivacySettings>(key: K) => set[key] ?? DEFAULT_PRIVACY[key];
  return {
    lastSeen: pick("lastSeen"),
    readReceipts: pick("readReceipts"),
    typing: pick("typing"),
    messages: pick("messages"),
    groups: pick("groups"),
    findableByEmail: pick("findableByEmail"),
    defaultTimer: pick("defaultTimer"),
  };
};

export const allows = (audience: PrivacyAudience, isContact: boolean): boolean =>
  audience === "everyone" || (audience === "contacts" && isContact);

export const hasBlocked = (user: PrivacySubject, otherId: unknown): boolean =>
  (user.blockedUsers ?? []).some((id) => String(id) === String(otherId));

export const blockBetween = (a: PrivacySubject, b: PrivacySubject): boolean =>
  hasBlocked(a, b._id) || hasBlocked(b, a._id);

const isSelf = (a: PrivacySubject, b: PrivacySubject): boolean => String(a._id) === String(b._id);

/** Online and last seen. Mutual: someone who shows theirs to nobody sees nobody's. */
export const canSeePresence = (
  viewer: PrivacySubject,
  subject: PrivacySubject,
  isContact: boolean,
): boolean =>
  isSelf(viewer, subject) ||
  (!blockBetween(viewer, subject) &&
    privacyOf(viewer).lastSeen !== "nobody" &&
    allows(privacyOf(subject).lastSeen, isContact));

/** What someone has read. Mutual. Only asked about people in the same accepted chat. */
export const canSeeReads = (viewer: PrivacySubject, subject: PrivacySubject): boolean =>
  isSelf(viewer, subject) ||
  (!blockBetween(viewer, subject) &&
    privacyOf(viewer).readReceipts &&
    privacyOf(subject).readReceipts);

/**
 * That a message reached someone's device. It happens when they're online, so it
 * would give away what a hidden last seen hides: the same rule covers both.
 */
export const canSeeDelivery = (viewer: PrivacySubject, subject: PrivacySubject): boolean =>
  canSeePresence(viewer, subject, true);

export const canSeeTyping = (viewer: PrivacySubject, subject: PrivacySubject): boolean =>
  !blockBetween(viewer, subject) && privacyOf(subject).typing;

/** Someone you blocked stops seeing your photo, so they can't see it change either. */
export const canSeeAvatar = (viewer: PrivacySubject, subject: PrivacySubject): boolean =>
  isSelf(viewer, subject) || !hasBlocked(subject, viewer._id);
