"use client";

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/stores/authStore";
import { getSocket } from "@/lib/socket";
import { chatCache, chatKeys, flattenPages, setReactions, type MessagePages } from "@/lib/chatCache";
import type { IReaction } from "@/types";

/** Toggles `userId` in `emoji`'s reactors, dropping emojis nobody uses. */
export function toggleReaction(reactions: IReaction[], emoji: string, userId: string): IReaction[] {
  const existing = reactions.find((r) => r.emoji === emoji);
  if (!existing) return [...reactions, { emoji, reactedBy: [userId] }];
  return reactions
    .map((r) =>
      r.emoji !== emoji
        ? r
        : {
            ...r,
            reactedBy: r.reactedBy.includes(userId)
              ? r.reactedBy.filter((id) => id !== userId)
              : [...r.reactedBy, userId],
          },
    )
    .filter((r) => r.reactedBy.length > 0);
}

/** Optimistic reaction toggle; the server's `message:reaction` confirms it. */
export function useReactions(chatId: string) {
  const queryClient = useQueryClient();
  const currentUserId = useAuthStore((s) => s.user?._id);

  const handleReact = useCallback(
    (messageId: string, emoji: string) => {
      if (!currentUserId) return;
      const data = queryClient.getQueryData<MessagePages>(chatKeys.messages(chatId));
      const message = flattenPages(data).find((m) => m._id === messageId);
      if (!message) return;

      const reactions = toggleReaction(message.reactions, emoji, currentUserId);
      chatCache(queryClient).setMessages(chatId, (d) => setReactions(d, messageId, reactions));
      getSocket().emit("message:react", { messageId, chatId, emoji });
    },
    [chatId, currentUserId, queryClient],
  );

  return { handleReact };
}
