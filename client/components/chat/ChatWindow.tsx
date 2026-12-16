"use client";

import { useState, useEffect, useMemo } from "react";
import { ImageIcon } from "lucide-react";

import { IChat, IMessage } from "@/types";
import { useAuthStore } from "@/stores/authStore";
import { usePresenceStore, type TypingUser } from "@/stores/presenceStore";
import { useReactions } from "@/hooks/useReactions";
import { isViewingChat, markChatRead } from "@/lib/messaging";

import { ChatHeader } from "./ChatHeader";
import { MessageList } from "./MessageList";
import { MessageInput, queueImage } from "./MessageInput";
import { TypingIndicator } from "./TypingIndicator";
import { DetailsPanel } from "./DetailsPanel";
import type { BlockState } from "./BlockedComposer";

interface ChatWindowProps {
  chat: IChat;
}

const NO_TYPING: TypingUser[] = [];

function getChatDisplayName(chat: IChat, currentUserId: string): string {
  if (chat.type === "group") return chat.name ?? "Group";
  const other = chat.members.find((m) => m._id !== currentUserId);
  return other?.name ?? "Unknown";
}

/** Why you can't write in this direct chat, if you can't. */
export function blockStateFor(
  chat: IChat,
  currentUserId: string,
  blockedUsers: string[],
): BlockState | null {
  if (chat.type !== "direct") return null;
  const other = chat.members.find((m) => m._id !== currentUserId);
  if (!other || other.deleted) return { kind: "gone" };
  if (blockedUsers.includes(other._id))
    return { kind: "byMe", userId: other._id, name: other.name };
  if (chat.blockedByOther) return { kind: "byThem" };
  return null;
}

const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");

export function ChatWindow({ chat }: ChatWindowProps) {
  const currentUser = useAuthStore((s) => s.user);
  const { handleReact } = useReactions(chat._id);
  const [replyTo, setReplyTo] = useState<IMessage | null>(null);
  const [editing, setEditing] = useState<IMessage | null>(null);
  const [dragging, setDragging] = useState(false);
  const typing = usePresenceStore((s) => s.typingUsers[chat._id] ?? NO_TYPING);

  const chatName = getChatDisplayName(chat, currentUser?._id ?? "");
  const blocked = useMemo(
    () =>
      blockStateFor(
        chat,
        currentUser?._id ?? "",
        currentUser?.blockedUsers ?? [],
      ),
    [chat, currentUser?._id, currentUser?.blockedUsers],
  );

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

  function startReply(message: IMessage) {
    setEditing(null);
    setReplyTo(message);
  }

  function startEdit(message: IMessage) {
    setReplyTo(null);
    setEditing(message);
  }

  // ── Drop images anywhere on the conversation ──────────────────────────────
  function handleDrop(e: React.DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragging(false);
    if (blocked) return;
    const images = [...e.dataTransfer.files].filter((f) =>
      f.type.startsWith("image/"),
    );
    images.forEach((file, i) =>
      queueImage(chat._id, file, i === 0 ? replyTo : null),
    );
    if (images.length > 0) setReplyTo(null);
  }

  return (
    <div className="flex h-full w-full min-w-0">
      <section className="flex h-full min-w-0 flex-1 flex-col" aria-label={chatName}>
        <ChatHeader chat={chat} />
        <div
          className="bg-doodle relative flex h-full min-h-0 flex-col overflow-hidden"
          onDragOver={(e) => {
            if (!hasFiles(e) || blocked) return;
            e.preventDefault();
            if (!dragging) setDragging(true);
          }}
          onDragLeave={(e) => {
            // Only when leaving the drop area, not moving between its children
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              setDragging(false);
          }}
          onDrop={handleDrop}
        >
          <MessageList
            chat={chat}
            chatName={chatName}
            onReply={startReply}
            onReact={blocked ? undefined : handleReact}
            onEdit={startEdit}
          />

          <TypingIndicator names={typing.map((t) => t.name)} />

          <MessageInput
            // One input per chat: its text is that chat's draft
            key={chat._id}
            chatId={chat._id}
            replyTo={replyTo}
            onClearReply={() => setReplyTo(null)}
            editing={editing}
            onCancelEdit={() => setEditing(null)}
            blocked={blocked}
          />

          {dragging && (
            <div className="pointer-events-none absolute inset-3 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium text-foreground">
              <ImageIcon aria-hidden="true" className="size-6 stroke-[1.5] text-accent-ink" />
              Drop to send
            </div>
          )}
        </div>
      </section>

      <DetailsPanel chat={chat} />
    </div>
  );
}
