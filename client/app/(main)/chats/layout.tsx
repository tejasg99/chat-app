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
 * Desktop: list and conversation side by side.
 * Mobile: the list on /chats, the conversation on /chats/[chatId].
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
          "h-full w-full md:w-auto md:shrink-0",
          hasOpenChat ? "hidden md:block" : "block",
        )}
      >
        <ErrorBoundary>
          <ChatList />
        </ErrorBoundary>
      </div>

      <main
        className={cn(
          "flex-1 min-w-0 h-full",
          hasOpenChat ? "flex" : "hidden md:flex",
        )}
      >
        {children}
      </main>
    </div>
  );
}
