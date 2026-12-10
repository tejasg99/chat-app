import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

/**
 * The conversation's details panel (the third pane).
 *
 * On wide screens it sits beside the conversation and stays open between
 * visits (`pinned`). On narrower screens it slides over the conversation and
 * closes when you leave (`overlay`), so a phone never opens a chat behind it.
 * `profileId` is the person it shows, or null for the chat itself (group
 * info, or the other person in a DM).
 */
interface UiState {
  pinned: boolean;
  overlay: boolean;
  profileId: string | null;
  setOpen: (wide: boolean, open: boolean) => void;
  showProfile: (wide: boolean, userId: string) => void;
  showChat: () => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      pinned: false,
      overlay: false,
      profileId: null,
      setOpen: (wide, open) =>
        set(wide ? { pinned: open, profileId: null } : { overlay: open, profileId: null }),
      showProfile: (wide, userId) =>
        set(wide ? { pinned: true, profileId: userId } : { overlay: true, profileId: userId }),
      showChat: () => set({ profileId: null }),
    }),
    {
      name: "chat2vent:ui",
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ pinned: s.pinned }),
    },
  ),
);
