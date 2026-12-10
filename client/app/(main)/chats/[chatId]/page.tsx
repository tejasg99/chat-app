"use client";

import { useEffect } from "react";
import { useParams, notFound } from "next/navigation";
import { toast } from "sonner";

import { useChat } from "@/hooks/useChats";
import { useChatStore } from "@/stores/chatStore";
import { ChatWindow } from "@/components/chat/ChatWindow";
import { ChatWindowSkeleton } from "@/components/skeletons/ChatWindowSkeleton";
import { ErrorBoundary } from "@/components/shared/ErrorBoundary";

export default function ChatPage() {
  const params = useParams();
  const chatId = params?.chatId as string;
  const setActiveChatId = useChatStore((s) => s.setActiveChatId);

  // The chat comes from the (live) chat list, so header, members and
  // receipts update along with it
  const { chat, isLoading, error } = useChat(chatId);

  useEffect(() => {
    setActiveChatId(chatId);
    return () => setActiveChatId(null);
  }, [chatId, setActiveChatId]);

  useEffect(() => {
    if (error) toast.error("Couldn't load this chat. Try again");
  }, [error]);

  // The list loaded and this chat isn't in it: not yours, or gone
  if (!isLoading && !error && !chat) return notFound();

  // The chat list and page shell come from chats/layout.tsx
  return (
    <div className="h-full w-full min-w-0">
      <ErrorBoundary>
        {chat ? <ChatWindow key={chat._id} chat={chat} /> : <ChatWindowSkeleton />}
      </ErrorBoundary>
    </div>
  );
}
