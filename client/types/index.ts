// ─── User ────────────────────────────────────────────────────────────────────

export type UserRole = "user" | "admin";

// Shapes match the server's DTO serializers (server/utils/serializers.ts).

/** What you can see about another user (chat members, message senders). */
export interface IPublicUser {
  _id: string;
  name: string;
  avatar?: string;
  isOnline: boolean;
  lastSeen: string;
}

/** A user from search results or a profile lookup (includes email). */
export interface IUserWithEmail extends IPublicUser {
  email: string;
}

/** Another user's profile, as shown in the profile panel. */
export interface IUserProfile extends IUserWithEmail {
  createdAt: string;
}

/** The signed-in user's own profile. */
export interface IUser extends IUserWithEmail {
  role: UserRole;
  blockedUsers: string[];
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
  createdAt: string;
  updatedAt: string;
}

// ─── Message ─────────────────────────────────────────────────────────────────

export type MessageType = "text" | "image" | "system";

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
  sender: { _id: string; name: string };
}

export interface IMessage {
  _id: string;
  chat: string;
  sender: Pick<IPublicUser, "_id" | "name" | "avatar">;
  /** Text, or the image URL for image messages. Empty for deleted messages. */
  content: string;
  type: MessageType;
  /** Pixel size of image messages (missing on older messages) */
  image?: { width: number; height: number } | null;
  replyTo?: IReplyTo | null;
  reactions: IReaction[];
  readBy: string[];
  isDeleted: boolean;
  createdAt: string;
  updatedAt?: string;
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
  | "spam"
  | "harassment"
  | "hate_speech"
  | "inappropriate_content"
  | "other";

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

export interface ReadReceiptPayload {
  chatId: string;
  userId: string;
  messageIds: string[];
  readAt: string;
}

export interface ServerToClientEvents {
  "message:new": (message: IMessage) => void;
  "message:deleted": (data: { messageId: string; chatId: string }) => void;
  "message:reaction": (data: {
    messageId: string;
    chatId: string;
    reactions: IReaction[];
  }) => void;
  "message:read": (data: ReadReceiptPayload) => void;
  "chat:new": (chat: IChat) => void;
  "user:online": (data: { userId: string }) => void;
  "user:offline": (data: { userId: string; lastSeen: string }) => void;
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
  "message:send": (data: {
    chatId: string;
    content: string;
    type?: MessageType;
    replyTo?: string;
  }) => void;
  "message:delete": (data: { messageId: string; chatId: string }) => void;
  "message:read": (data: { chatId: string }) => void;
  "message:react": (data: {
    messageId: string;
    chatId: string;
    emoji: string;
  }) => void;
  "typing:start": (data: { chatId: string }) => void;
  "typing:stop": (data: { chatId: string }) => void;
  "chat:join": (chatId: string, ack?: (res: { ok: boolean }) => void) => void;
  "chat:leave": (chatId: string) => void;
  /** Hand the live socket a refreshed access token */
  "auth:refresh": (token: string, ack?: (res: { ok: boolean }) => void) => void;
}
