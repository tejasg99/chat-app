import { create } from "zustand";
import type { IOutgoingMessage } from "@/types";

/*
 * Messages this tab has sent but the server hasn't confirmed yet, or that
 * failed. They render after the conversation's confirmed messages. When the
 * server's copy arrives (send ack or `message:new`, matched by clientId) the
 * entry is removed and the real message takes its place.
 */
interface OutboxState {
  byChat: Record<string, IOutgoingMessage[]>;
  add: (message: IOutgoingMessage) => void;
  update: (clientId: string, patch: Partial<IOutgoingMessage>) => void;
  /** Drops the entry (confirmed or discarded) and frees its image preview */
  remove: (clientId: string) => void;
  find: (clientId: string) => IOutgoingMessage | undefined;
  all: () => IOutgoingMessage[];
  clear: () => void;
}

const mapAll = (
  byChat: Record<string, IOutgoingMessage[]>,
  fn: (list: IOutgoingMessage[]) => IOutgoingMessage[],
) => Object.fromEntries(Object.entries(byChat).map(([chatId, list]) => [chatId, fn(list)]));

export const useOutboxStore = create<OutboxState>()((set, get) => ({
  byChat: {},

  add: (message) =>
    set((s) => ({
      byChat: {
        ...s.byChat,
        [message.chatId]: [...(s.byChat[message.chatId] ?? []), message],
      },
    })),

  update: (clientId, patch) =>
    set((s) => ({
      byChat: mapAll(s.byChat, (list) =>
        list.map((m) => (m.clientId === clientId ? { ...m, ...patch } : m)),
      ),
    })),

  remove: (clientId) => {
    const entry = get().find(clientId);
    if (!entry) return;
    if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    set((s) => ({
      byChat: mapAll(s.byChat, (list) => list.filter((m) => m.clientId !== clientId)),
    }));
  },

  find: (clientId) =>
    Object.values(get().byChat)
      .flat()
      .find((m) => m.clientId === clientId),

  all: () => Object.values(get().byChat).flat(),

  clear: () => {
    get()
      .all()
      .forEach((m) => m.previewUrl && URL.revokeObjectURL(m.previewUrl));
    set({ byChat: {} });
  },
}));
