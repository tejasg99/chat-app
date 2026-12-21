"use client";

import { useQuery } from "@tanstack/react-query";
import api from "@/lib/axios";
import { chatKeys } from "@/lib/chatCache";
import type { ApiResponse, IChat } from "@/types";

/**
 * The signed-in user's chats, newest activity first. Fetched once and then
 * kept current by socket events (hooks/useRealtime.ts); refetched
 * whenever the socket connects.
 */
export function useChats() {
  return useQuery({
    queryKey: chatKeys.list,
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<IChat[]>>("/chats");
      if (!data.data) throw new Error(data.message);
      return data.data;
    },
    // Socket events keep it fresh; every connect invalidates it
    staleTime: Infinity,
  });
}

/** One chat from the list. `isLoading` covers the list's first load. */
export function useChat(chatId: string) {
  const query = useChats();
  return {
    chat: query.data?.find((c) => c._id === chatId),
    isLoading: query.isLoading,
    error: query.error,
  };
}
