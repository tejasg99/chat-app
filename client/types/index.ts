// ─── User ────────────────────────────────────────────────────────────────────

export type UserRole = "user" | "admin";

// Shapes match the server's DTO serializers (server/utils/serializers.ts).

/** What you can see about another user (chat members, message senders). */
export interface IPublicUser {
  _id: string;
  name: string;
  avatar?: string;
  /** Both missing when their privacy settings, yours, or a block hide them */
  isOnline?: boolean;
  lastSeen?: string;
  /** The account was deleted */
  deleted?: boolean;
}

/**
 * A user from search results. The email is only present when it's exactly
 * what was searched for; other people's emails are never shown otherwise.
 */
export interface ISearchUser extends IPublicUser {
  email?: string;
}

/** Another user's profile, as shown in the profile panel (never their email). */
export interface IUserProfile extends IPublicUser {
  /** Only for people you share a chat with */
  createdAt?: string;
}

/** Just enough to show someone in a list (e.g. the blocked list) */
export interface IUserSummary {
  _id: string;
  name: string;
  avatar: string;
}

/** Who a privacy setting lets in. A contact is someone you share a chat with. */
export type PrivacyAudience = "everyone" | "contacts" | "nobody";

export interface PrivacySettings {
  /** Who sees when you're online and were last seen */
  lastSeen: PrivacyAudience;
  readReceipts: boolean;
  typing: boolean;
  /** Who can start a direct chat with you */
  messages: PrivacyAudience;
  /** Who can put you in a group without asking */
  groups: PrivacyAudience;
  findableByEmail: boolean;
  /** Disappearing-message timer for chats you start, in seconds; 0 is off */
  defaultTimer: number;
}

/** The signed-in user's own profile. */
export interface IUser extends IPublicUser {
  privacy: PrivacySettings;
  email: string;
  /** False until they follow the link we emailed (or sign in with Google) */
  emailVerified: boolean;
  role: UserRole;
  /** Two-step sign-in is on */
  twoFactorEnabled?: boolean;
  /** Encrypted chats are set up on this account */
  e2ee?: boolean;
  blockedUsers: string[];
  /** False for Google-only accounts. Only present on GET /users/me. */
  hasPassword?: boolean;
  createdAt: string;
  updatedAt: string;
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

export interface AuthSession {
  accessToken: string;
  user: IUser;
}

/** A signed-in device, from GET /auth/sessions */
export interface ISession {
  _id: string;
  platform: "web" | "mobile";
  userAgent: string;
  ip: string;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

// ─── Chat ────────────────────────────────────────────────────────────────────

export type ChatType = "direct" | "group";

/**
 * How far a member has read / received a chat. ISO times. null: nothing yet.
 * Missing: private (their settings or yours), so nothing may be inferred either.
 */
export interface IReadState {
  user: string;
  lastReadAt?: string | null;
  lastDeliveredAt?: string | null;
}

export interface IChat {
  _id: string;
  type: ChatType;
  name?: string;
  avatar?: string;
  members: IPublicUser[];
  admins: string[];
  lastMessage: IMessage | null;
  createdBy: string;
  isActive: boolean;
  readStates: IReadState[];
  /** Your unread messages in this chat. Missing on chat:updated broadcasts. */
  unreadCount?: number;
  /** Direct chats: the other person has blocked you. Missing on broadcasts. */
  blockedByOther?: boolean;
  /** Direct chats waiting to be accepted: by you ("incoming") or by them ("outgoing") */
  request: "incoming" | "outgoing" | null;
  /** Outgoing requests: how many more messages you can send before they accept */
  requestMessagesLeft?: number;
  /** Groups, for admins: people who haven't answered their invite */
  invited?: IUserSummary[];
  /** Groups: people who join see only what's sent from then on */
  hideHistory?: boolean;
  /** Disappearing-message timer in seconds; 0 (or missing) is off */
  disappearAfter?: number;
  /** When encryption was turned on; messages from before aren't encrypted */
  encryptedAt?: string | null;
  /** Encryption is off and could be turned on: everyone has it set up. In groups, for admins. */
  canEncrypt?: true;
  /** Groups that aren't encrypted, for admins: people whose app isn't ready for it */
  encryptionWaitsFor?: IUserSummary[];
  /** Encrypted groups: number of the current signed member list; 0 is none yet */
  epoch?: number;
  /** Encrypted groups: the encrypted name and photo, and who encrypted them */
  profile?: ISealedProfile | null;
  createdAt: string;
  updatedAt: string;
}

export interface ISealedProfile {
  ciphertext: string;
  by: string;
}

/** A group you've been asked into. No members or messages until you accept. */
export interface IGroupInvite {
  chatId: string;
  /** Empty for an encrypted group: it's in `profile` */
  name: string;
  avatar: string;
  profile?: ISealedProfile | null;
  memberCount: number;
  invitedBy: IUserSummary;
  at: string;
}

// ─── Message ─────────────────────────────────────────────────────────────────

/** "encrypted" turns into text or image once opened (lib/encryption.ts) */
export type MessageType = "text" | "image" | "system" | "encrypted";

/** An encrypted message as the server holds it */
export interface IEncryptedBody {
  ciphertext: string;
  /** Lets a report prove what the message said (lib/e2ee/payload.ts) */
  commitment: string;
}

/** "me": hide it from yourself. "everyone": wipe it for the whole chat. */
export type DeleteScope = "me" | "everyone";

export type SystemEvent =
  | "group_created"
  | "member_added"
  /** Accepted an invite */
  | "member_joined"
  | "member_left"
  | "member_removed"
  | "group_renamed"
  | "group_avatar_changed"
  | "admin_promoted"
  | "admin_demoted"
  | "admin_assigned"
  /** A direct chat started by random matching */
  | "random_match"
  /** The disappearing-message timer changed to `value` seconds ("0" is off) */
  | "timer_changed"
  /** Messages in this direct chat are encrypted from here on */
  | "encryption_on"
  /** They started over with new keys, so their security number is a new one */
  | "keys_changed";

/** What a system message records; names are as they were at the time */
export interface ISystemInfo {
  event: SystemEvent;
  actor: { _id: string; name: string };
  targets: { _id: string; name: string }[];
  value: string | null;
}

export interface IReaction {
  emoji: string;
  reactedBy: string[];
}

export interface IReplyTo {
  _id: string;
  /** Empty when the replied-to message was deleted */
  content: string;
  type: MessageType;
  isDeleted: boolean;
  /** Sent before you joined the group, so the text isn't given */
  hidden?: boolean;
  /** With `hidden`: from before you cleared the chat, not before you joined */
  cleared?: boolean;
  /** Type "encrypted": what's needed to open the quoted message */
  encrypted?: IEncryptedBody & { clientId: string };
  sender: { _id: string; name: string };
}

export interface IMessage {
  _id: string;
  chat: string;
  sender: Pick<IPublicUser, "_id" | "name" | "avatar">;
  /**
   * Text, or a photo's URL (lib/config.ts photoSrc). Photo URLs are yours alone and
   * run out; GET /messages/:id/photo gives a new one. Empty for deleted messages,
   * and for photos in a request you haven't accepted.
   */
  content: string;
  type: MessageType;
  /** Type "encrypted". `file` links to the encrypted photo, "" in a request, null for text */
  encrypted?: IEncryptedBody & { file: string | null };
  /** Pixel size of image messages (missing on older messages) */
  image?: { width: number; height: number } | null;
  replyTo?: IReplyTo | null;
  reactions: IReaction[];
  isDeleted: boolean;
  /** Deleted for everyone by a group admin, not the sender */
  removedByAdmin?: boolean;
  /** Disappearing messages: when it goes. The app removes it then (lib/expiry.ts). */
  expiresAt?: string;
  /** When the text was last edited (missing or null if never) */
  editedAt?: string | null;
  /** System messages (group changes) */
  system?: ISystemInfo | null;
  /** The sender's own id for the message, used to match it to its pending copy */
  clientId?: string | null;
  createdAt: string;
  updatedAt?: string;
}

/** A live message, plus the recipients who had a device online to receive it */
export interface INewMessage extends IMessage {
  /** Part of a message request you haven't accepted: no notification */
  request?: boolean;
  deliveredTo?: string[];
}

/** A message this tab is still sending (or failed to send). Lives in the outbox. */
export interface IOutgoingMessage {
  clientId: string;
  chatId: string;
  type: "text" | "image";
  /** Text, or empty for images */
  content: string;
  replyTo: IReplyTo | null;
  createdAt: string;
  status: "sending" | "failed";
  error?: string;
  /** The server's copy has arrived; the entry is about to be removed */
  confirmed?: boolean;
  /** Images: the file (kept for retry), a local preview and upload progress 0–1 */
  file?: File;
  previewUrl?: string;
  image?: { width: number; height: number } | null;
  progress?: number;
}

// ─── Pagination ───────────────────────────────────────────────────────────────

export interface PaginatedMessages {
  messages: IMessage[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number;
}

// ─── API Response ─────────────────────────────────────────────────────────────

export interface ApiResponse<T> {
  success: boolean;
  statusCode: number;
  message: string;
  data: T | null;
}

// ─── Report ──────────────────────────────────────────────────────────────────

export type ReportReason =
  "spam" | "harassment" | "hate_speech" | "inappropriate_content" | "other";

export type ReportStatus = "pending" | "reviewed" | "resolved" | "dismissed";
export type ReportTargetType = "user" | "message";

export interface IReport {
  _id: string;
  reportedBy: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  description?: string;
  status: ReportStatus;
  reviewedBy?: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Socket ──────────────────────────────────────────────────────────────────

/** A member's read or delivered mark moved forward to `at` */
export interface ReceiptPayload {
  chatId: string;
  userId: string;
  at: string;
}

export type SendMessageAck =
  | { ok: true; message: IMessage }
  /** `code` is there when the app can do something about it, e.g. "roster_changed" */
  | { ok: false; error: string; code?: string };
export type MessageAck = SendMessageAck;
/** Reply to `match:find`: paired now, or waiting for someone else to ask */
export type MatchAck =
  | { ok: true; status: "matched"; chat: IChat }
  | { ok: true; status: "waiting" }
  | { ok: false; error: string };

export interface ServerToClientEvents {
  "message:new": (message: INewMessage) => void;
  "message:deleted": (data: {
    messageId: string;
    chatId: string;
    removedByAdmin?: true;
  }) => void;
  /** You deleted these for yourself, here or on another device */
  "message:hidden": (data: { chatId: string; messageIds: string[] }) => void;
  /** Their disappearing timer ran out */
  "message:expired": (data: { chatId: string; messageIds: string[] }) => void;
  /** You cleared this chat up to `at`, here or on another device */
  "chat:cleared": (data: { chatId: string; at: string }) => void;
  "message:updated": (message: IMessage) => void;
  "message:reaction": (data: {
    messageId: string;
    chatId: string;
    reactions: IReaction[];
  }) => void;
  "chat:read": (data: ReceiptPayload) => void;
  "chat:delivered": (data: ReceiptPayload) => void;
  /** Keys are waiting for this device, or someone's changed */
  "crypto:sync": () => void;
  "chat:new": (chat: IChat) => void;
  "chat:updated": (chat: IChat) => void;
  /** `hidden`: you deleted it (it comes back with the next message) */
  "chat:removed": (data: { chatId: string; hidden?: true }) => void;
  /** Someone asked for a random match while you were waiting */
  "match:found": (data: { chat: IChat }) => void;
  "invite:new": (invite: IGroupInvite) => void;
  /** An invite is gone: answered on another device, or taken back */
  "invite:removed": (data: { chatId: string }) => void;
  "user:online": (data: { userId: string }) => void;
  /** You can't see this person's presence any more */
  "user:hidden": (data: { userId: string }) => void;
  /** Your privacy settings changed (this or another device) */
  "user:privacy": (data: { privacy: PrivacySettings }) => void;
  "user:offline": (data: { userId: string; lastSeen: string }) => void;
  "presence:snapshot": (data: { online: string[] }) => void;
  /** Your block list changed (this or another device) */
  "user:blocks": (data: { blockedUsers: string[] }) => void;
  "typing:start": (data: {
    chatId: string;
    userId: string;
    name: string;
  }) => void;
  "typing:stop": (data: { chatId: string; userId: string }) => void;
  error: (data: { message: string }) => void;
  /** The server is about to drop this socket because its access token expired */
  "auth:expired": () => void;
}

export interface ClientToServerEvents {
  "message:send": (
    data: {
      chatId: string;
      /** One of the two: readable text, or an encrypted message */
      content?: string;
      encrypted?: IEncryptedBody;
      replyTo?: string;
      clientId?: string;
    },
    ack: (res: SendMessageAck) => void,
  ) => void;
  "message:delete": (data: {
    messageId: string;
    chatId: string;
    scope?: DeleteScope;
  }) => void;
  "message:edit": (
    data: { messageId: string; content?: string; encrypted?: IEncryptedBody; epoch?: number },
    ack: (res: MessageAck) => void,
  ) => void;
  "message:read": (data: { chatId: string }) => void;
  "message:react": (data: {
    messageId: string;
    chatId: string;
    emoji: string;
  }) => void;
  "typing:start": (data: { chatId: string }) => void;
  "typing:stop": (data: { chatId: string }) => void;
  /** Pair me with someone else who is looking, or wait for them */
  "match:find": (ack: (res: MatchAck) => void) => void;
  /** Stop waiting for a random match */
  "match:cancel": (ack?: (res: { ok: boolean }) => void) => void;
  /** Hand the live socket a refreshed access token */
  "auth:refresh": (token: string, ack?: (res: { ok: boolean }) => void) => void;
}

// ─── Moderation ───────────────────────────────────────────────────────────────

/** A report as the admin page sees it (GET /reports) */
export interface IAdminReport {
  _id: string;
  reason: ReportReason;
  description: string;
  status: ReportStatus;
  createdAt: string;
  /** No email: an admin opens it on purpose, which is logged */
  reportedBy: { _id: string; name: string } | null;
  targetType: ReportTargetType;
  /** Message reports: the chat it was in. Optional: older servers don't send it. */
  chatId?: string | null;
  /** The reported user, or the sender of the reported message */
  user: {
    _id: string;
    name: string;
    email: string;
    isBanned: boolean;
    isDeleted: boolean;
  } | null;
  message: {
    _id: string;
    content: string;
    type: string;
    isDeleted: boolean;
  } | null;
  /** A copy of the reported message and the 5 before it, kept until 90 days after closing */
  evidence: IReportEvidence[];
}

export interface IReportEvidence {
  messageId: string;
  sender: { _id: string; name: string };
  type: string;
  /**
   * Text, or a photo link that works for admins; "" once the photo is gone, and for type
   * "encrypted": a message the reporter's device couldn't open
   */
  content: string;
  /** Opens the photo when it's an encrypted file */
  photoKey?: { info: string; mime: string } | null;
  sentAt: string;
  editedAt: string | null;
  /** The reported message itself */
  reported: boolean;
}

/** One entry of the append-only moderation log (GET /admin/log) */
export interface IModerationLogEntry {
  _id: string;
  action:
    | "user_banned"
    | "user_unbanned"
    | "report_status_changed"
    | "reporter_revealed"
    | "chat_viewed"
    | "user_chats_viewed";
  actor: { _id: string; name: string };
  targetType: "user" | "report" | "chat";
  targetId: string;
  targetLabel: string;
  reason: string;
  detail?: string;
  createdAt: string;
}

/** What sign-in answers when two-step is on: no session yet, a token for the code step */
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  challengeToken: string;
}

/** A chat as the moderation tools list it (POST /admin/users/:id/chats) */
export interface IAdminChatSummary {
  _id: string;
  type: "direct" | "group";
  /** "" for encrypted groups */
  name: string;
  members: { _id: string; name: string }[];
  encrypted: boolean;
  isActive: boolean;
  updatedAt: string;
}

/** A message as the moderation tools show it (POST /admin/chats/:id/messages) */
export interface IAdminMessage {
  _id: string;
  sender: { _id: string; name: string };
  type: "text" | "image" | "system" | "encrypted";
  content: string;
  isDeleted: boolean;
  removedByAdmin: boolean;
  hiddenFor: number;
  editedAt: string | null;
  createdAt: string;
}
