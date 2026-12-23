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
  expiredIn,
  hidePresence,
  type MessagePages,
  inviteKeys,
  markDeleted,
  removeInvite,
  setReactions,
  unreadTotal,
  upsertInvite,
} from "@/lib/chatCache";
import { refetchLatest } from "@/lib/liveQuery";
import {
  confirmMessage,
  isViewingChat,
  markChatRead,
  retryFailed,
} from "@/lib/messaging";
import { showMessageNotification, setUnreadTitle } from "@/lib/notifications";
import {
  pinChats,
  pokeEncryption,
  readNow,
  startEncryption,
} from "@/lib/encryption";
import { groupFace, startGroups } from "@/lib/groups";
import { useAuthStore } from "@/stores/authStore";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { useChatStore } from "@/stores/chatStore";
import { useOutboxStore } from "@/stores/outboxStore";
import { usePresenceStore } from "@/stores/presenceStore";
import type { IChat, IGroupInvite, IMessage } from "@/types";

// Disappearing messages leave the screen on time, whether or not the server's
// sweeper has got to them yet
const EXPIRY_CHECK_MS = 1000;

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
    const stopEncryption = startEncryption(me());
    const stopGroups = startGroups();
    const forget = useEncryptionStore.getState().forget;
    const presence = usePresenceStore.getState;
    const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();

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
      // Catch up on whatever happened while there was no connection. That includes
      // the first connect: the chat list usually loads before it.
      // The open conversation refetches now; others refetch when opened.
      refetchLatest(queryClient, chatKeys.list);
      refetchLatest(queryClient, chatKeys.allMessages);
      refetchLatest(queryClient, inviteKeys.list);
      pokeEncryption();
      retryFailed();
      const active = useChatStore.getState().activeChatId;
      if (active && isViewingChat(active)) markChatRead(active);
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
      const { knownChat } = cache.addMessage(message, {
        currentUserId: me(),
        viewing,
      });
      if (!knownChat) refetchLatest(queryClient, chatKeys.list);

      if (viewing) {
        markChatRead(message.chat);
      } else if (!message.request) {
        const notify = (readable: IMessage) =>
          showMessageNotification(
            readable,
            cache.getChat(message.chat),
            me(),
            () => router.push(`/chats/${message.chat}`),
          );
        // The notification is written here, so it can say what an encrypted message says
        if (message.encrypted) void readNow(message).then(notify);
        else notify(message);
      }
    });

    on("message:deleted", ({ messageId, chatId, removedByAdmin }) => {
      cache.setMessages(chatId, (data) =>
        markDeleted(data, messageId, !!removedByAdmin),
      );
      cache.setList((list) => applyDeletedPreview(list, chatId, messageId));
      forget([messageId]);
    });

    // Deleted for yourself on another device, or gone with their timer
    const removeMessages = (
      chatId: string,
      ids: string[],
      quote: "deleted" | "drop",
    ) => {
      if (cache.removeMessages(chatId, ids, quote))
        refetchLatest(queryClient, chatKeys.list);
      forget(ids);
    };
    on("message:hidden", ({ chatId, messageIds }) =>
      removeMessages(chatId, messageIds, "deleted"),
    );
    on("message:expired", ({ chatId, messageIds }) =>
      removeMessages(chatId, messageIds, "drop"),
    );
    on("chat:cleared", ({ chatId, at }) => cache.clearChat(chatId, at));

    on("message:updated", (message) => cache.applyEdited(message));

    on("message:reaction", ({ messageId, chatId, reactions }) => {
      cache.setMessages(chatId, (data) =>
        setReactions(data, messageId, reactions),
      );
    });

    on("crypto:sync", pokeEncryption);

    // ── Receipts ────────────────────────────────────────────────────────────
    on("chat:read", (receipt) => {
      cache.setList((list) => applyReceipt(list, receipt, "read", me()));
    });
    on("chat:delivered", (receipt) => {
      cache.setList((list) => applyReceipt(list, receipt, "delivered", me()));
    });

    // ── Chat membership ─────────────────────────────────────────────────────
    const seedPresence = (chat: IChat) =>
      chat.members.forEach(
        (m) => m._id !== me() && m.isOnline && presence().setOnline(m._id),
      );

    on("chat:new", (chat) => {
      const known = cache.getChat(chat._id);
      cache.upsertChat(chat);
      seedPresence(chat);
      // Chats you created or joined yourself are already on screen, and a stranger's
      // request waits quietly in Requests. A group you still have an invite to is one you joined
      // (the server drops the invite right after this event).
      const invites = queryClient.getQueryData<IGroupInvite[]>(inviteKeys.list);
      const joined = invites?.some((i) => i.chatId === chat._id);
      const mine = chat.createdBy === me() || joined;
      if (!known && !mine && chat.request !== "incoming") {
        toast.message(
          chat.type === "group"
            ? `You were added to ${chat.encryptedAt ? "an encrypted group" : (chat.name ?? "a group")}`
            : "New conversation",
        );
      }
    });

    on("chat:updated", (chat) => {
      const wasRequest = cache.getChat(chat._id)?.request === "incoming";
      cache.upsertChat(chat);
      seedPresence(chat);
      // Accepted on another device: its photos can be shown now
      if (wasRequest && !chat.request) {
        refetchLatest(queryClient, chatKeys.messages(chat._id));
      }
    });

    on("chat:removed", ({ chatId, hidden }) => {
      const chat = cache.getChat(chatId);
      cache.removeChat(chatId);
      useOutboxStore
        .getState()
        .all()
        .filter((m) => m.chatId === chatId)
        .forEach((m) => useOutboxStore.getState().remove(m.clientId));
      if (useChatStore.getState().activeChatId === chatId) {
        // A deleted request or chat goes because you deleted it
        if (chat?.request !== "incoming" && !hidden) {
          const name = chat?.type === "group" ? groupFace(chat).name : "this chat";
          toast.message(`You're no longer in ${name}`);
        }
        router.push("/chats");
      }
    });

    on("invite:new", (invite) =>
      cache.setInvites((list) => upsertInvite(list, invite)),
    );
    on("invite:removed", ({ chatId }) =>
      cache.setInvites((list) => removeInvite(list, chatId)),
    );

    // ── Presence & typing ───────────────────────────────────────────────────
    on("presence:snapshot", ({ online }) =>
      presence().setInitialPresence(online),
    );
    on("user:blocks", ({ blockedUsers }) =>
      useAuthStore.getState().updateUser({ blockedUsers }),
    );
    on("user:privacy", ({ privacy }) => {
      useAuthStore.getState().updateUser({ privacy });
      // What you share decides what you see: receipts and last seen go both ways
      refetchLatest(queryClient, chatKeys.list);
    });
    on("user:hidden", ({ userId }) => {
      presence().hide(userId);
      cache.setList((list) => hidePresence(list, userId));
      Object.keys(presence().typingUsers).forEach((chatId) =>
        stopTyping(chatId, userId),
      );
      void queryClient.invalidateQueries({
        queryKey: ["user-profile", userId],
      });
    });
    on("user:online", ({ userId }) => presence().setOnline(userId));
    on("user:offline", ({ userId, lastSeen }) => {
      presence().setOffline(userId, lastSeen);
      Object.keys(presence().typingUsers).forEach((chatId) =>
        stopTyping(chatId, userId),
      );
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

    // ── Disappearing messages ───────────────────────────────────────────────
    const expiryTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, data] of queryClient.getQueriesData<MessagePages>({
        queryKey: chatKeys.allMessages,
      })) {
        const ids = expiredIn(data, now);
        if (ids.length > 0) removeMessages(String(key[1]), ids, "drop");
      }
      // A preview whose time is up, in a chat that isn't loaded
      const stale = cache
        .getChats()
        ?.filter(
          (c) =>
            c.lastMessage?.expiresAt &&
            Date.parse(c.lastMessage.expiresAt) <= now,
        );
      for (const chat of stale ?? []) {
        removeMessages(chat._id, [chat.lastMessage!._id], "drop");
      }
    }, EXPIRY_CHECK_MS);
    on("connect", onConnect);
    if (socket.connected) onConnect();
    else socket.connect();

    return () => {
      offs.forEach((off) => off());
      typingTimers.forEach(clearTimeout);
      clearInterval(expiryTimer);
      stopGroups();
      stopEncryption();
      disconnectSocket();
    };
  }, [isAuthenticated, queryClient, router]);

  // ── Unread total in the tab title ─────────────────────────────────────────
  useEffect(() => {
    const update = () => {
      setUnreadTitle(
        unreadTotal(queryClient.getQueryData<IChat[]>(chatKeys.list)),
      );
    };
    update();
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[0] !== chatKeys.list[0]) return;
      update();
      const userId = useAuthStore.getState().user?._id;
      if (userId) pinChats(queryClient.getQueryData<IChat[]>(chatKeys.list), userId);
    });
    return () => {
      unsubscribe();
      setUnreadTitle(0);
    };
  }, [queryClient]);
}
