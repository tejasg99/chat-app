import { Request } from "express";
import { Document, Types } from "mongoose";

// ─── User ────────────────────────────────────────────────────────────────────

export type UserRole = "user" | "admin";

/** Who a privacy setting lets in. A contact is someone you share a chat with. */
export type PrivacyAudience = "everyone" | "contacts" | "nobody";

export interface PrivacySettings {
  /** Who sees when you're online and were last seen. "nobody" also hides others' from you. */
  lastSeen: PrivacyAudience;
  /** Off: nobody sees what you've read, and you don't see what they have */
  readReceipts: boolean;
  /** Off: nobody sees you typing */
  typing: boolean;
  /** Who can start a direct chat with you */
  messages: PrivacyAudience;
  /** Who can put you in a group; anyone else's add becomes an invite */
  groups: PrivacyAudience;
  /** People who type your whole email address into search find you */
  findableByEmail: boolean;
  /** Disappearing-message timer for chats you start, in seconds; 0 is off (utils/timer.ts) */
  defaultTimer: number;
}

export interface IUser extends Document {
  _id: Types.ObjectId;
  name: string;
  email: string;
  password?: string;
  avatar?: string;
  /** Cloudinary id of an uploaded avatar; unset for Google photos */
  avatarPublicId?: string;
  role: UserRole;
  isOnline: boolean;
  lastSeen: Date;
  googleId?: string;
  /** Someone proved they own the email address: by an emailed link or Google sign-in */
  emailVerified?: boolean;
  /** Two-step sign-in is on */
  twoFactorEnabled?: boolean;
  /** Two-step secrets (select: false; see services/twoFactor.service.ts) */
  twoFactor?: {
    secret?: string;
    pendingSecret?: string;
    pendingAt?: Date;
    lastUsedStep?: number;
    recoveryCodes?: string[];
    enabledAt?: Date;
  };
  /** Hashes of recent sign-in devices (select: false) */
  knownDevices?: string[];
  /** Created by sign-up and not verified yet: can't sign in with the password until it is */
  pendingSignup?: boolean;
  /** Banned by a moderator, or the account was deleted: can't sign in */
  isBlocked: boolean;
  blockedUsers: Types.ObjectId[];
  /** Missing (or partly missing) on older accounts: read it with privacyOf() */
  privacy?: Partial<PrivacySettings>;
  /** Encrypted chats are set up: people can write to them encrypted (M15) */
  e2ee?: boolean;
  /** ...and every app they use can handle encrypted groups too (M16) */
  e2eeGroups?: boolean;
  /** Set when the owner deleted the account (the document stays, anonymised) */
  deletedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// ─── Passport / Express namespace augmentation ────────────────────────────────
// This makes Express.User = IUser, so req.user is typed correctly everywhere
// without needing a separate AuthenticatedRequest interface
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface User extends IUser {}
    interface Request {
      /** Session id from the access token, set by the protect middleware */
      sessionId?: string;
    }
  }
}

// ─── JWT ─────────────────────────────────────────────────────────────────────

/** No email or other personal data: anything with the token can read its payload (S31) */
export interface JwtAccessPayload {
  userId: string;
  /** Session id: access tokens die with their session */
  sid: string;
}

// ─── Express ─────────────────────────────────────────────────────────────────

// AuthenticatedRequest no longer needs to redefine user —
// it now inherits the correct type from the namespace augmentation above
export interface AuthenticatedRequest extends Request {
  user?: IUser; // IUser now matches Express.User via the augmentation
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

export interface SignupInput {
  name: string;
  email: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface SessionMeta {
  platform: "web" | "mobile";
  userAgent: string;
  ip: string;
}

export interface SessionDTO {
  _id: string;
  platform: "web" | "mobile";
  userAgent: string;
  ip: string;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

// ─── User Update ─────────────────────────────────────────────────────────────

export interface UpdateProfileInput {
  name?: string;
}

/** An avatar stored by one of the upload routes */
export interface AvatarImage {
  url: string;
  publicId: string;
}

// ─── Chat ────────────────────────────────────────────────────────────────────

export type ChatType = "direct" | "group";

/** A first direct message to someone who shares no chat with the sender (S27) */
export interface IMessageRequest {
  from: Types.ObjectId;
  /** Who has to accept */
  to: Types.ObjectId;
  /** Messages sent so far; capped until it's accepted */
  count: number;
  /** `to` deleted it: hidden from them, and `from` isn't told */
  declinedAt?: Date;
}

/** Someone asked into a group who has to accept first */
export interface IGroupInvite {
  user: Types.ObjectId;
  by: Types.ObjectId;
  at: Date;
}

/** An encrypted group's name and photo, as the server holds them */
export interface IGroupProfile {
  /** Megolm ciphertext, like a message's */
  ciphertext: string;
  /** Whose device encrypted it */
  by: Types.ObjectId;
  /** The photo, encrypted in the browser */
  image?: StoredPhoto;
}

export interface IChat extends Document {
  _id: Types.ObjectId;
  type: ChatType;
  name?: string; // only for group chats
  avatar?: string; // only for group chats
  avatarPublicId?: string;
  members: Types.ObjectId[];
  admins: Types.ObjectId[];
  lastMessage?: Types.ObjectId;
  createdBy: Types.ObjectId;
  isActive: boolean;
  /** Direct chats: sorted "userA:userB", unique (see chat.model.ts) */
  directKey?: string;
  /** Set while a direct chat waits to be accepted; gone once it is */
  request?: IMessageRequest;
  /** Groups: people invited who haven't answered */
  invites?: IGroupInvite[];
  /** Groups: people who join see only what's sent from then on. Missing means on. */
  hideHistory?: boolean;
  /** Seconds each new message lives; missing is off */
  disappearAfter?: number;
  /** Every message since then is encrypted. Never turned off again (M15, groups M16) */
  encryptedAt?: Date;
  /** Encrypted groups: which signed member list is current (groupRoster.model.ts); 0 is none yet */
  epoch?: number;
  /** Encrypted groups: the name and photo, readable only by the people in the member list */
  profile?: IGroupProfile;
  createdAt: Date;
  updatedAt: Date;
}

// ─── Message ─────────────────────────────────────────────────────────────────

/** "encrypted" is text or a photo: the server can't tell more than whether there's a file */
export type MessageType = "text" | "image" | "system" | "encrypted";

/** What a system message records (group changes). Rendered by the client. */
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
  /** Nobody was admin any more, so the server made `actor` one */
  | "admin_assigned"
  /** A direct chat started by random matching: `actor` asked, `targets[0]` was waiting */
  | "random_match"
  /** `actor` set the disappearing-message timer to `value` seconds ("0" is off) */
  | "timer_changed"
  /** `actor` turned on encryption for this chat, or started it that way (M15) */
  | "encryption_on"
  /** `actor` started over with new keys, so their security number is a new one */
  | "keys_changed";

/** A user named in a system message, with their name at the time */
export interface ISystemUser {
  user: Types.ObjectId;
  name: string;
}

export interface ISystemInfo {
  event: SystemEvent;
  actor: ISystemUser;
  targets: ISystemUser[];
  /** Event detail, e.g. the new group name */
  value?: string;
}

export interface IReaction {
  emoji: string;
  reactedBy: Types.ObjectId[];
}

/** What the server holds of an encrypted message (docs/encryption.md) */
export interface EncryptedBody {
  /** Megolm ciphertext, as the library's JSON */
  ciphertext: string;
  /** HMAC of the text, so a report can prove what it said (services/franking.service.ts) */
  commitment: string;
}

export interface IMessage extends Document {
  _id: Types.ObjectId;
  chat: Types.ObjectId;
  sender: Types.ObjectId;
  /** Type "text": sealed when `sealed` is set (utils/messageBox.ts); read it with readableContent */
  content: string;
  /** `content` is sealed at rest. Rows from before sealing don't have it. */
  sealed?: boolean;
  type: MessageType;
  replyTo?: Types.ObjectId;
  /** An image message's photo. `content` holds nothing useful for these. */
  image?: StoredPhoto;
  /** Type "encrypted": `content` is empty, and `image` is an encrypted file if there's a photo */
  encrypted?: EncryptedBody;
  reactions: IReaction[];
  /** Legacy: only used to count unread messages in chats with no read state yet */
  readBy: Types.ObjectId[];
  isDeleted: boolean;
  /** Deleted for everyone by a group admin */
  removedByAdmin?: boolean;
  /** "Delete for me": not shown to these people */
  hiddenFor?: Types.ObjectId[];
  /** Disappearing messages: gone after this */
  expiresAt?: Date;
  /** When the text was last edited, null if never */
  editedAt?: Date | null;
  /** Set on type "system" */
  system?: ISystemInfo;
  clientId?: string;
  createdAt: Date;
  updatedAt: Date;
}

/** How far one member has read / received one chat (see chatMemberState.model.ts) */
export interface IChatMemberState extends Document {
  _id: Types.ObjectId;
  chat: Types.ObjectId;
  user: Types.ObjectId;
  lastReadAt: Date | null;
  lastDeliveredAt: Date | null;
  /** Messages before this aren't shown to the member (they joined later) */
  historyFrom?: Date | null;
  /** They cleared the chat: nothing before this is shown to them */
  clearedAt?: Date | null;
  /** They deleted the chat: out of their list until a newer message */
  hiddenAt?: Date | null;
}

// ─── Chat Service Inputs ──────────────────────────────────────────────────────

export interface CreateDirectChatInput {
  currentUserId: string;
  targetUserId: string;
  /** Runs only when a new chat is about to be created; throwing stops it (rate limits) */
  beforeCreate?: () => Promise<void>;
  /** Both asked for a random match, so neither has to accept the other */
  matched?: boolean;
}

export interface CreateGroupChatInput {
  /** Left out for an encrypted group: the server isn't told */
  name?: string;
  members: string[];
  createdBy: string;
  hideHistory?: boolean;
  /** Starts encrypted. Nothing can be sent until its creator signs the member list (M16). */
  encrypted?: boolean;
}

export interface SendMessageInput {
  chatId: string;
  senderId: string;
  content: string;
  type?: MessageType;
  replyTo?: string;
  image?: StoredPhoto;
  /** Instead of `content`, in an encrypted chat. Needs a clientId. */
  encrypted?: EncryptedBody;
  /** Encrypted groups: the member list it was encrypted for */
  epoch?: number;
  /** Client-made id that makes retries idempotent */
  clientId?: string;
}

export interface GetMessagesInput {
  chatId: string;
  userId: string;
  cursor?: string; // _id of the oldest message the client already has
  limit?: number;
}

export interface PaginatedMessages {
  messages: MessageDTO[];
  nextCursor: string | null; // Pass this back on the next request
  hasMore: boolean;
  total: number;
}

// ─── DTOs (what the API and sockets send) ─────────────────────────────────────
// Built by utils/serializers.ts. Ids are strings and dates are ISO strings.

export interface UserSummaryDTO {
  _id: string;
  name: string;
  avatar: string;
}

export interface PublicUserDTO extends UserSummaryDTO {
  /** Both missing when the person's privacy settings (or a block) hide them */
  isOnline?: boolean;
  lastSeen?: string;
  /** The account was deleted */
  deleted?: true;
  email?: string;
}

export interface SelfUserDTO extends PublicUserDTO {
  privacy: PrivacySettings;
  email: string;
  /** False until the owner follows the link we email them (or signs in with Google) */
  emailVerified: boolean;
  role: UserRole;
  /** Two-step sign-in is on */
  twoFactorEnabled: boolean;
  /** Encrypted chats are set up on this account */
  e2ee: boolean;
  blockedUsers: string[];
  /** False for accounts that only sign in with Google. Only on GET /users/me. */
  hasPassword?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Another user's profile: public fields, plus when they joined for contacts. Never the email. */
export interface UserProfileDTO extends PublicUserDTO {
  createdAt?: string;
}

export interface SystemInfoDTO {
  event: SystemEvent;
  actor: { _id: string; name: string };
  targets: { _id: string; name: string }[];
  value: string | null;
}

export interface ReactionDTO {
  emoji: string;
  reactedBy: string[];
}

export interface ReplyToDTO {
  _id: string;
  content: string;
  type: MessageType;
  isDeleted: boolean;
  /** Sent before the reader joined, so the text isn't given */
  hidden?: true;
  /** With `hidden`: it's from before they cleared the chat, not before they joined */
  cleared?: true;
  /** Type "encrypted": what the reader's device needs to open the quote */
  encrypted?: EncryptedBody & { clientId: string };
  sender: { _id: string; name: string };
}

export interface MessageDTO {
  _id: string;
  chat: string;
  sender: UserSummaryDTO;
  /**
   * The text. For photos a signed URL that only works for the reader, and not for
   * long (GET /messages/:id/photo gives a new one); empty in a request they haven't accepted.
   */
  content: string;
  type: MessageType;
  /**
   * Type "encrypted". `file` is a signed link to the encrypted photo, like `content` is for
   * other photos: null when there's none, empty in a request they haven't accepted.
   */
  encrypted?: EncryptedBody & { file: string | null };
  image: { width: number; height: number } | null;
  replyTo: ReplyToDTO | null;
  reactions: ReactionDTO[];
  isDeleted: boolean;
  /** Deleted for everyone by a group admin, not the sender */
  removedByAdmin?: true;
  /** Disappearing messages: ISO time it goes. Clients remove it then too. */
  expiresAt?: string;
  /** ISO time of the last edit, null if never edited */
  editedAt: string | null;
  /** Details of a system message, null for other types */
  system: SystemInfoDTO | null;
  /** Echo of the sender's client-made id, so the sender can match its pending copy */
  clientId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A live message, plus which recipients had a device online to receive it */
export interface NewMessagePayload extends MessageDTO {
  /** Part of a message request the receiver hasn't accepted: don't notify */
  request?: true;
  /** Filled in for the sender only */
  deliveredTo: string[];
}

export interface ReadStateDTO {
  user: string;
  /** null: nothing yet. Missing: they (or you) keep this private. */
  lastReadAt?: string | null;
  lastDeliveredAt?: string | null;
}

export interface ChatDTO {
  _id: string;
  type: ChatType;
  name?: string;
  avatar: string;
  members: PublicUserDTO[];
  admins: string[];
  lastMessage: MessageDTO | null;
  createdBy: string;
  isActive: boolean;
  /** Read/delivery progress of each member, for receipts */
  readStates: ReadStateDTO[];
  /** Messages from others the requesting user hasn't read. Absent on broadcasts. */
  unreadCount?: number;
  /** Direct chats only: the other person blocked the requesting user */
  blockedByOther?: boolean;
  /** Direct chats waiting to be accepted: by you ("incoming") or by them ("outgoing") */
  request: "incoming" | "outgoing" | null;
  /** Outgoing requests: how many more messages you can send before they accept */
  requestMessagesLeft?: number;
  /** Groups, for admins: people who haven't answered their invite */
  invited?: UserSummaryDTO[];
  /** Groups: people who join see only what's sent from then on */
  hideHistory?: boolean;
  /** Disappearing-message timer in seconds; 0 is off */
  disappearAfter: number;
  /** When encryption was turned on; messages before that aren't encrypted. null: it's off. */
  encryptedAt: string | null;
  /** Encryption is off and could be turned on: everyone here has it set up. In groups, for admins. */
  canEncrypt?: true;
  /** Groups that aren't encrypted, for admins: people whose app isn't ready for it */
  encryptionWaitsFor?: UserSummaryDTO[];
  /** Encrypted groups: number of the current signed member list */
  epoch?: number;
  /** Encrypted groups: the encrypted name and photo, and who encrypted them */
  profile?: GroupProfileDTO | null;
  createdAt: string;
  updatedAt: string;
}

export interface GroupProfileDTO {
  ciphertext: string;
  by: string;
}

/** One signed member list. Clients check the signature; the server can't make one. */
export interface GroupRosterDTO {
  epoch: number;
  /** JSON, exactly as it was signed */
  body: string;
  signature: string;
}

/** A group you've been asked into. No members or messages until you accept. */
export interface GroupInviteDTO {
  chatId: string;
  /** Encrypted groups: the name is empty, and in here for the invited person's device */
  profile?: GroupProfileDTO | null;
  name: string;
  avatar: string;
  memberCount: number;
  invitedBy: UserSummaryDTO;
  at: string;
}

// ─── Reaction ─────────────────────────────────────────────────────────────────

export interface IReactionToggleInput {
  messageId: string;
  userId: string;
  emoji: string;
}

// ─── Report ──────────────────────────────────────────────────────────────────

export type ReportReason =
  | "spam"
  | "harassment"
  | "hate_speech"
  | "inappropriate_content"
  | "other";

export type ReportStatus = "pending" | "reviewed" | "resolved" | "dismissed";

export type ReportTargetType = "user" | "message";

export interface IReport extends Document {
  _id: Types.ObjectId;
  reportedBy: Types.ObjectId;
  targetType: ReportTargetType;
  targetId: Types.ObjectId;
  reason: ReportReason;
  description?: string;
  status: ReportStatus;
  reviewedBy?: Types.ObjectId;
  chat?: Types.ObjectId;
  evidence?: IReportEvidence[];
  closedAt?: Date;
  evidenceUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** A copy of one message, kept with a report (S23) */
export interface IReportEvidence {
  messageId: Types.ObjectId;
  sender: { _id: Types.ObjectId; name: string };
  type: MessageType;
  /** Sealed at rest when `sealed` is set, like a message's text (utils/messageBox.ts) */
  content: string;
  sealed?: boolean;
  image?: StoredPhoto;
  /** Opens `image` when it's an encrypted file. Revealed by the reporter. */
  photoKey?: { info: string; mime: string };
  editedAt?: Date;
  sentAt: Date;
  reported: boolean;
}

// ─── Upload ───────────────────────────────────────────────────────────────────

/** Where a message's photo is kept. Never sent to clients. */
export interface StoredPhoto {
  /** Missing when the upload didn't report a size */
  width?: number;
  height?: number;
  /** Missing on photos from before Milestone 13 that migrate:photos hasn't moved yet */
  publicId?: string;
  format?: string;
  version?: number;
}

export interface UploadResult {
  version?: number;
  url: string;
  publicId: string;
  width?: number;
  height?: number;
  format?: string;
  bytes?: number;
}

// ─── Socket ──────────────────────────────────────────────────────────────────

export interface SocketUser {
  userId: string;
  socketId: string;
}

/** A member's read or delivery mark moved forward */
export interface ReceiptPayload {
  chatId: string;
  userId: string;
  /** ISO time; everything sent up to then is covered */
  at: string;
}

/** "me": hide it from yourself. "everyone": wipe it for the whole chat. */
export type DeleteScope = "me" | "everyone";

export type SendMessageAck =
  | { ok: true; message: MessageDTO }
  /** `code` is there when the app can do something about it, e.g. "roster_changed" */
  | { ok: false; error: string; code?: string };
export type MessageAck = SendMessageAck;
/** Reply to `match:find`: paired now, or waiting for someone to ask */
export type MatchAck =
  | { ok: true; status: "matched"; chat: ChatDTO }
  | { ok: true; status: "waiting" }
  | { ok: false; error: string };

export interface ServerToClientEvents {
  "message:new": (message: NewMessagePayload) => void;
  "message:deleted": (data: { messageId: string; chatId: string; removedByAdmin?: true }) => void;
  /** You deleted these for yourself (on this or another device) */
  "message:hidden": (data: { chatId: string; messageIds: string[] }) => void;
  /** Their disappearing-message timer ran out */
  "message:expired": (data: { chatId: string; messageIds: string[] }) => void;
  /** You cleared this chat up to `at` (on this or another device) */
  "chat:cleared": (data: { chatId: string; at: string }) => void;
  /** A message's text was edited */
  "message:updated": (message: MessageDTO) => void;
  "message:reaction": (data: {
    messageId: string;
    chatId: string;
    reactions: ReactionDTO[];
  }) => void;
  /** A member read the chat up to `at` (also reaches the reader's other tabs) */
  "chat:read": (data: ReceiptPayload) => void;
  /** Messages up to `at` reached one of the member's devices */
  "chat:delivered": (data: ReceiptPayload) => void;
  /** You were added to a chat (or created one) */
  "chat:new": (chat: ChatDTO) => void;
  /** A chat you're in changed: members, admins, name or avatar */
  "chat:updated": (chat: ChatDTO) => void;
  /** You are no longer a member of this chat */
  "chat:removed": (data: { chatId: string; hidden?: true }) => void;
  /** Someone asked for a random match while you were waiting: here's your chat */
  "match:found": (data: { chat: ChatDTO }) => void;
  /** You were asked into a group */
  "invite:new": (invite: GroupInviteDTO) => void;
  /** An invite is gone: answered on another device, or taken back */
  "invite:removed": (data: { chatId: string }) => void;
  "user:online": (data: { userId: string }) => void;
  /** You can't see this person's presence any more. Says nothing about where they are. */
  "user:hidden": (data: { userId: string }) => void;
  /** Your privacy settings changed (from this or another device) */
  "user:privacy": (data: { privacy: PrivacySettings }) => void;
  "user:offline": (data: { userId: string; lastSeen: string }) => void;
  /** Sent once on connect: which of your contacts are online right now */
  "presence:snapshot": (data: { online: string[] }) => void;
  /** Your block list changed (from this or another device) */
  "user:blocks": (data: { blockedUsers: string[] }) => void;
  "typing:start": (data: { chatId: string; userId: string; name: string }) => void;
  "typing:stop": (data: { chatId: string; userId: string }) => void;
  /** Something waits for your devices, or someone's keys changed: sync (POST /crypto/sync) */
  "crypto:sync": () => void;
  error: (data: { message: string }) => void;
  /** Sent just before the server disconnects a socket whose access token expired */
  "auth:expired": () => void;
}

export interface ClientToServerEvents {
  "message:send": (
    data: {
      chatId: string;
      content?: string;
      encrypted?: EncryptedBody;
      type?: MessageType;
      replyTo?: string;
      clientId?: string;
    },
    ack?: (res: SendMessageAck) => void,
  ) => void;
  "message:delete": (data: { messageId: string; chatId: string; scope?: DeleteScope }) => void;
  "message:edit": (
    data: { messageId: string; content?: string; encrypted?: EncryptedBody; epoch?: number },
    ack?: (res: MessageAck) => void,
  ) => void;
  "message:read": (data: { chatId: string }) => void;
  "message:react": (data: { messageId: string; chatId: string; emoji: string }) => void;
  "typing:start": (data: { chatId: string }) => void;
  "typing:stop": (data: { chatId: string }) => void;
  /** Pair me with someone else who is looking right now, or wait for them */
  "match:find": (ack?: (res: MatchAck) => void) => void;
  /** Stop waiting for a random match */
  "match:cancel": (ack?: (res: { ok: boolean }) => void) => void;
  /** Hands the socket a refreshed access token so it isn't disconnected at expiry */
  "auth:refresh": (token: string, ack?: (res: { ok: boolean }) => void) => void;
}

export interface InterServerEvents {
  ping: () => void;
}

export interface SocketData {
  userId: string;
  /** Chats the user belonged to at handshake; their rooms are joined on connect */
  chatIds: string[];
  name: string;
  sessionId: string;
  /** Access-token expiry, ms since epoch */
  tokenExpiresAt: number;
  /** This socket put the user in the random-match queue */
  waitingForMatch?: boolean;
}
