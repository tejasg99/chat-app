"use client";

import { useSelectedLayoutSegment } from "next/navigation";

import { cn } from "@/lib/utils";
import { ChatList } from "@/components/chat/ChatList";
import { ErrorBoundary } from "@/components/shared/ErrorBoundary";

/*
 * Shared shell for /chats and /chats/[chatId]. The chat list lives here so it
 * stays mounted (keeping its search text and scroll position) while you move
 * between conversations.
 *
 * Three panes: list (280) · conversation (fluid) · details (320, opened from
 * the conversation header). Below md the list and the conversation take
 * turns; below xl the details panel slides over the conversation.
 */
export default function ChatsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The [chatId] segment, or null on /chats
  const chatId = useSelectedLayoutSegment();
  const hasOpenChat = chatId !== null;

  return (
    <div className="flex h-full w-full">
      <div
        className={cn(
          "h-full w-full border-border md:w-70 md:shrink-0 md:border-r",
          hasOpenChat ? "hidden md:block" : "block",
        )}
      >
        <ErrorBoundary>
          <ChatList />
        </ErrorBoundary>
      </div>

      <main
        className={cn(
          "h-full min-w-0 flex-1",
          hasOpenChat ? "flex" : "hidden md:flex",
        )}
      >
        {children}
      </main>
    </div>
  );
}
