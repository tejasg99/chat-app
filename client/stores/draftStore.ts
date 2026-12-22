import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

/*
 * Unsent text per chat, so switching chats or reloading doesn't lose what
 * you were typing. Kept in localStorage for a week at most (S34), and cleared on
 * sign-out (lib/auth.ts) so nothing carries over to the next account on a
 * shared computer.
 */
export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface Draft {
  text: string;
  /** When it was last changed (ms) */
  savedAt: number;
}

interface DraftState {
  drafts: Record<string, Draft>;
  /** The chat's unsent text, or "" */
  getDraft: (chatId: string) => string;
  setDraft: (chatId: string, text: string) => void;
  clearDraft: (chatId: string) => void;
  dropOld: () => void;
  clearAll: () => void;
}

const isFresh = (draft: Draft) => Date.now() - draft.savedAt < DRAFT_MAX_AGE_MS;

const freshOnly = (drafts: Record<string, Draft>) =>
  Object.fromEntries(Object.entries(drafts).filter(([, draft]) => isFresh(draft)));

const without = (drafts: Record<string, Draft>, chatId: string) => {
  const next = { ...drafts };
  delete next[chatId];
  return next;
};

/** Version 0 kept plain strings. Their age isn't known, so their week starts now. */
export const migrateDrafts = (stored: unknown, version: number): Pick<DraftState, "drafts"> => {
  const drafts = (stored as { drafts?: Record<string, unknown> } | null)?.drafts ?? {};
  if (version >= 1) return { drafts: drafts as Record<string, Draft> };
  const savedAt = Date.now();
  return {
    drafts: Object.fromEntries(
      Object.entries(drafts)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .map(([chatId, text]) => [chatId, { text, savedAt }]),
    ),
  };
};

export const useDraftStore = create<DraftState>()(
  persist(
    (set, get) => ({
      drafts: {},
      getDraft: (chatId) => {
        const draft = get().drafts[chatId];
        return draft && isFresh(draft) ? draft.text : "";
      },
      setDraft: (chatId, text) =>
        set((state) => {
          if (!text.trim()) {
            return chatId in state.drafts
              ? { drafts: without(state.drafts, chatId) }
              : state;
          }
          return {
            drafts: { ...freshOnly(state.drafts), [chatId]: { text, savedAt: Date.now() } },
          };
        }),
      clearDraft: (chatId) =>
        set((state) =>
          chatId in state.drafts
            ? { drafts: without(state.drafts, chatId) }
            : state,
        ),
      dropOld: () =>
        set((state) =>
          Object.values(state.drafts).every(isFresh)
            ? state
            : { drafts: freshOnly(state.drafts) },
        ),
      clearAll: () => set({ drafts: {} }),
    }),
    {
      name: "chat2vent-drafts",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ drafts: state.drafts }),
      migrate: migrateDrafts,
      // Old drafts leave the disk too, not just the screen
      onRehydrateStorage: () => (state) => state?.dropOld(),
    },
  ),
);
