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
  role: UserRole;
  isOnline: boolean;
  lastSeen: Date;
  googleId?: string;
  isBlocked: boolean;
  blockedUsers: Types.ObjectId[];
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

export interface JwtAccessPayload {
  userId: string;
  email: string;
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
  avatar?: string;
}

// ─── Chat ────────────────────────────────────────────────────────────────────

export type ChatType = "direct" | "group";

export interface IChat extends Document {
  _id: Types.ObjectId;
  type: ChatType;
  name?: string; // only for group chats
  avatar?: string; // only for group chats
  members: Types.ObjectId[];
  admins: Types.ObjectId[];
  lastMessage?: Types.ObjectId;
  createdBy: Types.ObjectId;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// ─── Message ─────────────────────────────────────────────────────────────────

export type MessageType = "text" | "image" | "system";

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
  readBy: Types.ObjectId[];
  isDeleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// ─── Chat Service Inputs ──────────────────────────────────────────────────────

export interface CreateDirectChatInput {
  currentUserId: string;
  targetUserId: string;
}

export interface CreateGroupChatInput {
  name: string;
  members: string[];
  createdBy: string;
  avatar?: string;
}

export interface SendMessageInput {
  chatId: string;
  senderId: string;
  content: string;
  type?: MessageType;
  replyTo?: string;
  image?: { width: number; height: number };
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
  email?: string;
}

export interface SelfUserDTO extends PublicUserDTO {
  email: string;
  role: UserRole;
  blockedUsers: string[];
  createdAt: string;
  updatedAt: string;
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
  readBy: string[];
  isDeleted: boolean;
  createdAt: string;
  updatedAt: string;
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

export interface ReadReceiptPayload {
  chatId: string;
  userId: string;
  messageIds: string[];
  readAt: Date;
}

export interface ServerToClientEvents {
  "message:new": (message: MessageDTO) => void;
  "message:deleted": (data: { messageId: string; chatId: string }) => void;
  "message:reaction": (data: {
    messageId: string;
    chatId: string;
    reactions: ReactionDTO[];
  }) => void;
  "message:read": (data: ReadReceiptPayload) => void;
  "chat:new": (chat: ChatDTO) => void;
  "user:online": (data: { userId: string }) => void;
  "user:offline": (data: { userId: string; lastSeen: Date }) => void;
  "typing:start": (data: { chatId: string; userId: string; name: string }) => void;
  "typing:stop": (data: { chatId: string; userId: string }) => void;
  error: (data: { message: string }) => void;
  /** Sent just before the server disconnects a socket whose access token expired */
  "auth:expired": () => void;
}

export interface ClientToServerEvents {
  "message:send": (data: {
    chatId: string;
    content: string;
    type?: MessageType;
    replyTo?: string;
  }) => void;
  "message:delete": (data: { messageId: string; chatId: string }) => void;
  "message:read": (data: { chatId: string }) => void;
  "message:react": (data: { messageId: string; chatId: string; emoji: string }) => void;
  "typing:start": (data: { chatId: string }) => void;
  "typing:stop": (data: { chatId: string }) => void;
  /** Optional ack reports whether the join succeeded */
  "chat:join": (chatId: string, ack?: (res: { ok: boolean }) => void) => void;
  "chat:leave": (chatId: string) => void;
  /** Hands the socket a refreshed access token so it isn't disconnected at expiry */
  "auth:refresh": (token: string, ack?: (res: { ok: boolean }) => void) => void;
}

export interface InterServerEvents {
  ping: () => void;
}

export interface SocketData {
  userId: string;
  name: string;
  email: string;
  sessionId: string;
  /** Access-token expiry, ms since epoch */
  tokenExpiresAt: number;
}
