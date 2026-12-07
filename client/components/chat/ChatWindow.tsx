"use client";

import { useState, useEffect } from "react";

import { IChat, IMessage } from "@/types";
import { useAuthStore } from "@/stores/authStore";
import { usePresenceStore, type TypingUser } from "@/stores/presenceStore";
import { useReactions } from "@/hooks/useReactions";
import { isViewingChat, markChatRead } from "@/lib/messaging";

import { ChatHeader } from "./ChatHeader";
import { MessageList } from "./MessageList";
import { MessageInput } from "./MessageInput";
import { TypingIndicator } from "./TypingIndicator";

interface ChatWindowProps {
  chat: IChat;
}

const NO_TYPING: TypingUser[] = [];

function getChatDisplayName(chat: IChat, currentUserId: string): string {
  if (chat.type === "group") return chat.name ?? "Group Chat";
  const other = chat.members.find((m) => m._id !== currentUserId);
  return other?.name ?? "Unknown";
}

export function ChatWindow({ chat }: ChatWindowProps) {
  const currentUser = useAuthStore((s) => s.user);
  const { handleReact } = useReactions(chat._id);
  const [replyTo, setReplyTo] = useState<IMessage | null>(null);
  const typing = usePresenceStore((s) => s.typingUsers[chat._id] ?? NO_TYPING);

  const chatName = getChatDisplayName(chat, currentUser?._id ?? "");

  // ── Read receipts ─────────────────────────────────────────────────────────
  // Mark read on open, and again whenever the tab comes back into view.
  // Messages arriving while you look are marked read in useRealtime.
  useEffect(() => {
    const chatId = chat._id;
    const readIfViewing = () => {
      if (isViewingChat(chatId)) markChatRead(chatId);
    };
    markChatRead(chatId);
    window.addEventListener("focus", readIfViewing);
    document.addEventListener("visibilitychange", readIfViewing);
    return () => {
      window.removeEventListener("focus", readIfViewing);
      document.removeEventListener("visibilitychange", readIfViewing);
    };
  }, [chat._id]);

  return (
    <div className="flex flex-col h-full">
      <ChatHeader chat={chat} />
      <div className="flex flex-col bg-chat-doodle overflow-hidden h-full">
        <MessageList
          chat={chat}
          chatName={chatName}
          onReply={setReplyTo}
          onReact={handleReact}
        />

        <TypingIndicator names={typing.map((t) => t.name)} />

        <MessageInput
          chatId={chat._id}
          replyTo={replyTo}
          onClearReply={() => setReplyTo(null)}
        />
      </div>
    </div>
  );
}
