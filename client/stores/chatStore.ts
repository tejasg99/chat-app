import { create } from "zustand";

/*
 * UI state only. Chats and messages are server data and live in the
 * TanStack Query cache (see lib/chatCache.ts).
 */
interface ChatUiState {
  /** The conversation on screen, or null */
  activeChatId: string | null;
  setActiveChatId: (chatId: string | null) => void;
}

export const useChatStore = create<ChatUiState>()((set) => ({
  activeChatId: null,
  setActiveChatId: (activeChatId) => set({ activeChatId }),
}));
