import { create } from "zustand";

export interface TypingUser {
  userId: string;
  name: string;
}

/*
 * Live presence and typing, fed only by socket events:
 *   presence:snapshot  replaces the online set on every (re)connect
 *   user:online/offline keep it current; offline carries lastSeen
 */
interface PresenceState {
  onlineUsers: Set<string>;
  /** lastSeen from user:offline events, newer than any fetched user object */
  lastSeen: Record<string, string>;
  /** chatId → people typing there */
  typingUsers: Record<string, TypingUser[]>;

  setOnline: (userId: string) => void;
  setOffline: (userId: string, lastSeen?: string) => void;
  /** You can't see this person's presence any more: forget what we knew */
  hide: (userId: string) => void;
  setInitialPresence: (userIds: string[]) => void;
  addTyping: (chatId: string, userId: string, name: string) => void;
  removeTyping: (chatId: string, userId: string) => void;
  isOnline: (userId: string) => boolean;
  reset: () => void;
}

export const usePresenceStore = create<PresenceState>()((set, get) => ({
  onlineUsers: new Set(),
  lastSeen: {},
  typingUsers: {},

  setOnline: (userId) =>
    set((state) =>
      state.onlineUsers.has(userId)
        ? state
        : { onlineUsers: new Set([...state.onlineUsers, userId]) },
    ),

  setOffline: (userId, lastSeen) =>
    set((state) => {
      const onlineUsers = new Set(state.onlineUsers);
      onlineUsers.delete(userId);
      return {
        onlineUsers,
        ...(lastSeen && { lastSeen: { ...state.lastSeen, [userId]: lastSeen } }),
      };
    }),

  hide: (userId) =>
    set((state) => {
      const onlineUsers = new Set(state.onlineUsers);
      onlineUsers.delete(userId);
      const lastSeen = { ...state.lastSeen };
      delete lastSeen[userId];
      return { onlineUsers, lastSeen };
    }),

  setInitialPresence: (userIds) => set({ onlineUsers: new Set(userIds) }),

  addTyping: (chatId, userId, name) =>
    set((state) => {
      const current = state.typingUsers[chatId] ?? [];
      if (current.some((u) => u.userId === userId)) return state;
      return {
        typingUsers: { ...state.typingUsers, [chatId]: [...current, { userId, name }] },
      };
    }),

  removeTyping: (chatId, userId) =>
    set((state) => {
      const current = state.typingUsers[chatId] ?? [];
      if (!current.some((u) => u.userId === userId)) return state;
      return {
        typingUsers: {
          ...state.typingUsers,
          [chatId]: current.filter((u) => u.userId !== userId),
        },
      };
    }),

  isOnline: (userId) => get().onlineUsers.has(userId),

  reset: () => set({ onlineUsers: new Set(), lastSeen: {}, typingUsers: {} }),
}));
