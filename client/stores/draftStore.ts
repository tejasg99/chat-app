import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

/*
 * Unsent text per chat, so switching chats or reloading doesn't lose what
 * you were typing. Kept in localStorage and cleared on sign-out (lib/auth.ts)
 * so nothing carries over to the next account on a shared computer.
 */
interface DraftState {
  drafts: Record<string, string>;
  setDraft: (chatId: string, text: string) => void;
  clearDraft: (chatId: string) => void;
  clearAll: () => void;
}

const without = (drafts: Record<string, string>, chatId: string) => {
  const next = { ...drafts };
  delete next[chatId];
  return next;
};

export const useDraftStore = create<DraftState>()(
  persist(
    (set) => ({
      drafts: {},
      setDraft: (chatId, text) =>
        set((state) => {
          if (!text.trim()) {
            return chatId in state.drafts
              ? { drafts: without(state.drafts, chatId) }
              : state;
          }
          return { drafts: { ...state.drafts, [chatId]: text } };
        }),
      clearDraft: (chatId) =>
        set((state) =>
          chatId in state.drafts
            ? { drafts: without(state.drafts, chatId) }
            : state,
        ),
      clearAll: () => set({ drafts: {} }),
    }),
    {
      name: "chat2vent-drafts",
      storage: createJSONStorage(() => localStorage),
    },
  ),
);
