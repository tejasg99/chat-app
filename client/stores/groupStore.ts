import { create } from "zustand";
import type { GroupView } from "@/lib/e2ee/groups";

/*
 * Encrypted groups as this device sees them (M16): their names and photos, which the server
 * doesn't know, and whether their member lists check out. Filled by lib/groups.ts, kept in
 * memory only, and forgotten on signing out.
 */
export interface GroupFace {
  name: string;
  /** Object URL of the decrypted photo */
  photo?: string;
}

interface GroupStore {
  /** By chat id, invites included. The last name that could be read stays. */
  faces: Record<string, GroupFace>;
  views: Record<string, GroupView>;
  setFace: (chatId: string, face: GroupFace) => void;
  setView: (chatId: string, view: GroupView) => void;
  reset: () => void;
}

export const useGroupStore = create<GroupStore>()((set) => ({
  faces: {},
  views: {},
  setFace: (chatId, face) => set((s) => ({ faces: { ...s.faces, [chatId]: face } })),
  setView: (chatId, view) => set((s) => ({ views: { ...s.views, [chatId]: view } })),
  reset: () => set({ faces: {}, views: {} }),
}));
