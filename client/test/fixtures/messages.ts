import type { IChat, IMessage, IUser } from "@/types";

export const me: IUser = {
  _id: "u-me",
  name: "Ada Lovelace",
  email: "ada@example.com",
  avatar: "",
  role: "user",
  isOnline: true,
  lastSeen: "2026-01-01T00:00:00.000Z",
  emailVerified: true,
  privacy: {
    lastSeen: "contacts",
    readReceipts: true,
    typing: true,
    messages: "everyone",
    groups: "contacts",
    findableByEmail: true,
    defaultTimer: 0,
  },
  blockedUsers: [],
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z",
};

export const grace = { _id: "u-grace", name: "Grace Hopper", avatar: "" };

let n = 0;
export const makeMessage = (overrides: Partial<IMessage> = {}): IMessage => {
  n += 1;
  return {
    _id: `m-${n}`,
    chat: "c-1",
    sender: grace,
    content: `message ${n}`,
    type: "text",
    image: null,
    replyTo: null,
    reactions: [],
    isDeleted: false,
    createdAt: "2026-01-01T10:00:00.000Z",
    ...overrides,
  };
};

export const makeChat = (overrides: Partial<IChat> = {}): IChat => ({
  _id: "c-1",
  type: "direct",
  members: [
    { ...me, isOnline: true },
    { ...grace, isOnline: false, lastSeen: "2026-01-01T00:00:00.000Z" },
  ],
  admins: [],
  lastMessage: null,
  createdBy: me._id,
  isActive: true,
  readStates: [],
  unreadCount: 0,
  request: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});
