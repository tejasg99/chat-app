"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { disconnectSocket, getSocket } from "@/lib/socket";
import {
  applyDeletedPreview,
  applyReceipt,
  chatCache,
  chatKeys,
  markDeleted,
  setReactions,
} from "@/lib/chatCache";
import { confirmMessage, isViewingChat, markChatRead, retryFailed } from "@/lib/messaging";
import { showMessageNotification, setUnreadTitle } from "@/lib/notifications";
import { useAuthStore } from "@/stores/authStore";
import { useChatStore } from "@/stores/chatStore";
import { useOutboxStore } from "@/stores/outboxStore";
import { usePresenceStore } from "@/stores/presenceStore";
import type { IChat } from "@/types";

// Typing indicators expire if the stop event never comes (sender went offline).
// Senders repeat typing:start while they type (see useTyping).
const TYPING_TTL_MS = 6000;

/**
 * Connects the socket while signed in and turns every server event into a
 * cache or store update. Mounted once, by the (main) layout.
 *
 * The socket is subscribed to every chat the user is in (the server joins the
 * rooms), so the whole chat list stays live: order, previews, unread badges,
 * receipts and presence.
 */
export function useRealtime(): void {
  const queryClient = useQueryClient();
  const router = useRouter();
  // A boolean, not the token: the token rotates every few minutes and must not
  // tear down the socket (lib/socket.ts hands the live socket the new token)
  const isAuthenticated = useAuthStore((s) => s.status === "authenticated");

  useEffect(() => {
    if (!isAuthenticated) return;

    const socket = getSocket();
    const cache = chatCache(queryClient);
    const me = () => useAuthStore.getState().user?._id ?? "";
    const presence = usePresenceStore.getState;
    const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
    let connectedBefore = false;

    // Registers a listener and remembers how to remove it. (removeAllListeners
    // would also drop the auth listeners lib/socket.ts keeps on the socket.)
    const offs: (() => void)[] = [];
    const on = ((event: string, handler: (...args: never[]) => void) => {
      const loose = socket as unknown as {
        on: (e: string, h: typeof handler) => void;
        off: (e: string, h: typeof handler) => void;
      };
      loose.on(event, handler);
      offs.push(() => loose.off(event, handler));
    }) as unknown as typeof socket.on;

    const stopTyping = (chatId: string, userId: string) => {
      const key = `${chatId}:${userId}`;
      clearTimeout(typingTimers.get(key));
      typingTimers.delete(key);
      presence().removeTyping(chatId, userId);
    };

    // ── Connection lifecycle ────────────────────────────────────────────────
    const onConnect = () => {
      if (connectedBefore) {
        // Back from a disconnect: catch up on whatever happened meanwhile.
        // The open conversation refetches now; others refetch when opened.
        void queryClient.invalidateQueries({ queryKey: chatKeys.list });
        void queryClient.invalidateQueries({ queryKey: chatKeys.allMessages });
        retryFailed();
        const active = useChatStore.getState().activeChatId;
        if (active && isViewingChat(active)) markChatRead(active);
      }
      connectedBefore = true;
    };

    // ── Messages ────────────────────────────────────────────────────────────
    on("message:new", (message) => {
      const viewing = isViewingChat(message.chat);
      const fromMe = message.sender._id === me();
      if (fromMe) {
        // Our own send (this tab or another): replaces any pending copy
        confirmMessage(message);
        return;
      }

      stopTyping(message.chat, message.sender._id);
      const { knownChat } = cache.addMessage(message, { currentUserId: me(), viewing });
      if (!knownChat) void queryClient.invalidateQueries({ queryKey: chatKeys.list });

      if (viewing) {
        markChatRead(message.chat);
      } else {
        showMessageNotification(message, cache.getChat(message.chat), me(), () =>
          router.push(`/chats/${message.chat}`),
        );
      }
    });

    on("message:deleted", ({ messageId, chatId }) => {
      cache.setMessages(chatId, (data) => markDeleted(data, messageId));
      cache.setList((list) => applyDeletedPreview(list, chatId, messageId));
    });

    on("message:updated", (message) => cache.applyEdited(message));

    on("message:reaction", ({ messageId, chatId, reactions }) => {
      cache.setMessages(chatId, (data) => setReactions(data, messageId, reactions));
    });

    // ── Receipts ────────────────────────────────────────────────────────────
    on("chat:read", (receipt) => {
      cache.setList((list) => applyReceipt(list, receipt, "read", me()));
    });
    on("chat:delivered", (receipt) => {
      cache.setList((list) => applyReceipt(list, receipt, "delivered", me()));
    });

    // ── Chat membership ─────────────────────────────────────────────────────
    const seedPresence = (chat: IChat) =>
      chat.members.forEach((m) => m._id !== me() && m.isOnline && presence().setOnline(m._id));

    on("chat:new", (chat) => {
      const known = cache.getChat(chat._id);
      cache.upsertChat(chat);
      seedPresence(chat);
      // Chats you created yourself are already on screen
      if (!known && chat.createdBy !== me()) {
        toast.message(
          chat.type === "group" ? `You were added to ${chat.name ?? "a group"}` : "New conversation",
        );
      }
    });

    on("chat:updated", (chat) => {
      cache.upsertChat(chat);
      seedPresence(chat);
    });

    on("chat:removed", ({ chatId }) => {
      const chat = cache.getChat(chatId);
      cache.removeChat(chatId);
      useOutboxStore
        .getState()
        .all()
        .filter((m) => m.chatId === chatId)
        .forEach((m) => useOutboxStore.getState().remove(m.clientId));
      if (useChatStore.getState().activeChatId === chatId) {
        toast.message(`You're no longer in ${chat?.name ?? "this chat"}`);
        router.push("/chats");
      }
    });

    // ── Presence & typing ───────────────────────────────────────────────────
    on("presence:snapshot", ({ online }) => presence().setInitialPresence(online));
    on("user:blocks", ({ blockedUsers }) => useAuthStore.getState().updateUser({ blockedUsers }));
    on("user:online", ({ userId }) => presence().setOnline(userId));
    on("user:offline", ({ userId, lastSeen }) => {
      presence().setOffline(userId, lastSeen);
      Object.keys(presence().typingUsers).forEach((chatId) => stopTyping(chatId, userId));
    });

    on("typing:start", ({ chatId, userId, name }) => {
      if (userId === me()) return;
      presence().addTyping(chatId, userId, name);
      const key = `${chatId}:${userId}`;
      clearTimeout(typingTimers.get(key));
      typingTimers.set(
        key,
        setTimeout(() => stopTyping(chatId, userId), TYPING_TTL_MS),
      );
    });
    on("typing:stop", ({ chatId, userId }) => stopTyping(chatId, userId));

    on("error", ({ message }) => toast.error(message));
    on("connect", onConnect);
    if (socket.connected) onConnect();
    else socket.connect();

    return () => {
      offs.forEach((off) => off());
      typingTimers.forEach(clearTimeout);
      disconnectSocket();
    };
  }, [isAuthenticated, queryClient, router]);

  // ── Unread total in the tab title ─────────────────────────────────────────
  useEffect(() => {
    const update = () => {
      const chats = queryClient.getQueryData<IChat[]>(chatKeys.list) ?? [];
      setUnreadTitle(chats.reduce((sum, c) => sum + (c.unreadCount ?? 0), 0));
    };
    update();
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[0] === chatKeys.list[0]) update();
    });
    return () => {
      unsubscribe();
      setUnreadTitle(0);
    };
  }, [queryClient]);
}
