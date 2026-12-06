"use client";

import { useEffect, useRef } from "react";
import { toast } from "sonner";

import { getSocket, disconnectSocket } from "@/lib/socket";
import { useAuthStore } from "@/stores/authStore";
import { useChatStore } from "@/stores/chatStore";
import { useMessageStore } from "@/stores/messageStore";
import { usePresenceStore } from "@/stores/presenceStore";
import { ProtectedRoute } from "@/components/shared/ProtectedRoute";
import { ErrorBoundary } from "@/components/shared/ErrorBoundary";

export default function MainLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // A boolean, not the token: the token rotates every few minutes and must not
  // tear down the socket (lib/socket.ts hands the live socket the new token)
  const isAuthenticated = useAuthStore((s) => s.status === "authenticated");
  const { updateLastMessage, moveToTop, addChat, markLastMessageDeleted } =
    useChatStore();
  const { appendMessage, updateMessage, deleteMessage, markRead } =
    useMessageStore();
  const { setOnline, setOffline } = usePresenceStore();

  const socketInitialized = useRef(false);

  // Session restore (silent refresh) happens in <ProtectedRoute>.

  // ── Socket: connect + register all global listeners ───────────────────────
  useEffect(() => {
    if (!isAuthenticated || socketInitialized.current) return;
    socketInitialized.current = true;

    const socket = getSocket();

    if (!socket.connected) socket.connect();

    // ── Incoming message ──────────────────────────────────────────────────
    socket.on("message:new", (message) => {
      appendMessage(message.chat, message);
      updateLastMessage(message.chat, message);
      moveToTop(message.chat);
    });

    // ── Deleted message ───────────────────────────────────────────────────
    socket.on("message:deleted", ({ messageId, chatId }) => {
      deleteMessage(chatId, messageId);
      markLastMessageDeleted(chatId, messageId);
    });

    // ── Reaction update ───────────────────────────────────────────────────
    socket.on("message:reaction", ({ messageId, chatId, reactions }) => {
      // We need to get the current message and patch its reactions
      const messages = useMessageStore.getState().messages[chatId] ?? [];
      const msg = messages.find((m) => m._id === messageId);
      if (msg) {
        updateMessage(chatId, { ...msg, reactions });
      }
    });

    // ── Read receipts ─────────────────────────────────────────────────────
    socket.on("message:read", ({ chatId, userId, messageIds }) => {
      markRead(chatId, messageIds, userId);
    });

    // ── New chat (someone added you) ─────────────────────────────────────
    socket.on("chat:new", (chat) => {
      addChat(chat);
      socket.emit("chat:join", chat._id);
      toast.message(`New conversation: ${chat.name ?? "Direct message"}`);
    });

    // ── Presence ─────────────────────────────────────────────────────────
    socket.on("user:online", ({ userId }) => setOnline(userId));
    socket.on("user:offline", ({ userId }) => setOffline(userId));

    // ── Socket errors ─────────────────────────────────────────────────────
    socket.on("error", ({ message }) => {
      toast.error(`Socket error: ${message}`);
    });

    return () => {
      socket.off("message:new");
      socket.off("message:deleted");
      socket.off("message:reaction");
      socket.off("message:read");
      socket.off("chat:new");
      socket.off("user:online");
      socket.off("user:offline");
      socket.off("error");
      disconnectSocket();
      socketInitialized.current = false;
    };
  }, [
    isAuthenticated,
    appendMessage,
    updateMessage,
    deleteMessage,
    markRead,
    markLastMessageDeleted,
    updateLastMessage,
    moveToTop,
    addChat,
    setOnline,
    setOffline,
  ]);

  return (
    <ProtectedRoute>
      <ErrorBoundary>
        <div className="h-screen flex overflow-hidden bg-background">
          {children}
        </div>
      </ErrorBoundary>
    </ProtectedRoute>
  );
}
