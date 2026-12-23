import { create } from "zustand";
import type { EncryptionState } from "@/lib/e2ee/service";
import type { Opened } from "@/lib/e2ee/engine";

/*
 * Whether this browser can read encrypted chats, and the messages it has opened.
 * Decrypted text lives only here, in memory: the query cache keeps what the server
 * sent, and signing out or closing the tab forgets the rest.
 */
interface OpenedMessage {
  ciphertext: string;
  /** The value of `version` it was tried at; anything but "open" is worth trying again later */
  version: number;
  opened: Opened;
}

interface EncryptionStore extends EncryptionState {
  /** Goes up when keys or identities changed */
  version: number;
  opened: Record<string, OpenedMessage>;
  setState: (state: EncryptionState) => void;
  bump: () => void;
  remember: (messageId: string, ciphertext: string, version: number, opened: Opened) => void;
  forget: (messageIds: string[]) => void;
  reset: () => void;
}

const initial = {
  status: "starting" as const,
  needsPhrase: false,
  version: 0,
  opened: {},
};

export const useEncryptionStore = create<EncryptionStore>()((set) => ({
  ...initial,
  setState: ({ status, needsPhrase }) => set({ status, needsPhrase }),
  bump: () => set((s) => ({ version: s.version + 1 })),
  remember: (messageId, ciphertext, version, opened) =>
    set((s) => ({ opened: { ...s.opened, [messageId]: { ciphertext, version, opened } } })),
  forget: (messageIds) =>
    set((s) => {
      if (!messageIds.some((id) => id in s.opened)) return s;
      const gone = new Set(messageIds);
      return {
        opened: Object.fromEntries(Object.entries(s.opened).filter(([id]) => !gone.has(id))),
      };
    }),
  reset: () => set(initial),
}));
