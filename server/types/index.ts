import { Request } from "express";
import { Document, Types } from "mongoose";

// ─── User ────────────────────────────────────────────────────────────────────

export type UserRole = "user" | "admin";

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
  createdAt: Date;
  updatedAt: Date;
}

// ─── Message ─────────────────────────────────────────────────────────────────

export type MessageType = "text" | "image" | "system";

/** What a system message records (group changes). Rendered by the client. */
export type SystemEvent =
  | "group_created"
  | "member_added"
  | "member_left"
  | "member_removed"
  | "group_renamed"
  | "group_avatar_changed"
  | "admin_promoted"
  | "admin_demoted"
  /** Nobody was admin any more, so the server made `actor` one */
  | "admin_assigned"
  /** A direct chat started by random matching: `actor` asked, `targets[0]` was waiting */
  | "random_match";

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

export interface IMessage extends Document {
  _id: Types.ObjectId;
  chat: Types.ObjectId;
  sender: Types.ObjectId;
  content: string;
  type: MessageType;
  replyTo?: Types.ObjectId;
  /** Pixel size of an image message, from the upload provider */
  image?: { width: number; height: number };
  reactions: IReaction[];
  /** Legacy: only used to count unread messages in chats with no read state yet */
  readBy: Types.ObjectId[];
  isDeleted: boolean;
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
}

// ─── Chat Service Inputs ──────────────────────────────────────────────────────

export interface CreateDirectChatInput {
  currentUserId: string;
  targetUserId: string;
  /** Runs only when a new chat is about to be created; throwing stops it (rate limits) */
  beforeCreate?: () => Promise<void>;
}

export interface CreateGroupChatInput {
  name: string;
  members: string[];
  createdBy: string;
}

export interface SendMessageInput {
  chatId: string;
  senderId: string;
  content: string;
  type?: MessageType;
  replyTo?: string;
  image?: { width: number; height: number };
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
  isOnline: boolean;
  lastSeen: string;
  /** The account was deleted */
  deleted?: true;
  email?: string;
}

export interface SelfUserDTO extends PublicUserDTO {
  email: string;
  /** False until the owner follows the link we email them (or signs in with Google) */
  emailVerified: boolean;
  role: UserRole;
  /** Two-step sign-in is on */
  twoFactorEnabled: boolean;
  blockedUsers: string[];
  /** False for accounts that only sign in with Google. Only on GET /users/me. */
  hasPassword?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Another user's profile: public fields plus when they joined. Never the email. */
export interface UserProfileDTO extends PublicUserDTO {
  createdAt: string;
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
  sender: { _id: string; name: string };
}

export interface MessageDTO {
  _id: string;
  chat: string;
  sender: UserSummaryDTO;
  content: string;
  type: MessageType;
  image: { width: number; height: number } | null;
  replyTo: ReplyToDTO | null;
  reactions: ReactionDTO[];
  isDeleted: boolean;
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
  deliveredTo: string[];
}

export interface ReadStateDTO {
  user: string;
  lastReadAt: string | null;
  lastDeliveredAt: string | null;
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
  /** Messages from others the requesting user hasn't read. Absent on broadcasts to many users. */
  unreadCount?: number;
  /** Direct chats: the other person blocked the requesting user. Absent on broadcasts. */
  blockedByOther?: boolean;
  createdAt: string;
  updatedAt: string;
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
  createdAt: Date;
  updatedAt: Date;
}

// ─── Upload ───────────────────────────────────────────────────────────────────

export interface UploadResult {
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

export type SendMessageAck = { ok: true; message: MessageDTO } | { ok: false; error: string };
export type MessageAck = SendMessageAck;
/** Reply to `match:find`: paired now, or waiting for someone to ask */
export type MatchAck =
  | { ok: true; status: "matched"; chat: ChatDTO }
  | { ok: true; status: "waiting" }
  | { ok: false; error: string };

export interface ServerToClientEvents {
  "message:new": (message: NewMessagePayload) => void;
  "message:deleted": (data: { messageId: string; chatId: string }) => void;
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
  "chat:removed": (data: { chatId: string }) => void;
  /** Someone asked for a random match while you were waiting: here's your chat */
  "match:found": (data: { chat: ChatDTO }) => void;
  "user:online": (data: { userId: string }) => void;
  "user:offline": (data: { userId: string; lastSeen: string }) => void;
  /** Sent once on connect: which of your contacts are online right now */
  "presence:snapshot": (data: { online: string[] }) => void;
  /** Your block list changed (from this or another device) */
  "user:blocks": (data: { blockedUsers: string[] }) => void;
  "typing:start": (data: { chatId: string; userId: string; name: string }) => void;
  "typing:stop": (data: { chatId: string; userId: string }) => void;
  error: (data: { message: string }) => void;
  /** Sent just before the server disconnects a socket whose access token expired */
  "auth:expired": () => void;
}

export interface ClientToServerEvents {
  "message:send": (
    data: {
      chatId: string;
      content: string;
      type?: MessageType;
      replyTo?: string;
      clientId?: string;
    },
    ack?: (res: SendMessageAck) => void,
  ) => void;
  "message:delete": (data: { messageId: string; chatId: string }) => void;
  "message:edit": (
    data: { messageId: string; content: string },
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
