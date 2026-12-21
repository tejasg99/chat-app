"use client";

import { useEffect, useMemo } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import api from "@/lib/axios";
import { chatKeys, flattenPages, type MessagePages } from "@/lib/chatCache";
import type { ApiResponse, IMessage, PaginatedMessages } from "@/types";

interface UseMessagesReturn {
  /** Oldest first */
  messages: IMessage[];
  isLoading: boolean;
  isFetchingOlder: boolean;
  hasMore: boolean;
  loadOlder: () => Promise<void>;
}

/**
 * A conversation's history, newest page first, with older pages loaded on
 * scroll. New messages, deletions and reactions are written into this cache
 * by socket events; it refetches when the socket connects or when reopened stale.
 */
export function useMessages(chatId: string): UseMessagesReturn {
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: chatKeys.messages(chatId),
    queryFn: async ({ pageParam }) => {
      const { data } = await api.get<ApiResponse<PaginatedMessages>>(
        `/chats/${chatId}/messages`,
        { params: pageParam ? { cursor: pageParam } : {} },
      );
      if (!data.data) throw new Error(data.message);
      return data.data;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.hasMore ? (last.nextCursor ?? undefined) : undefined),
  });

  useEffect(() => {
    if (query.error) toast.error("Couldn't load messages. Try again");
  }, [query.error]);

  const messages = useMemo(() => flattenPages(query.data as MessagePages | undefined), [query.data]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = query;

  return {
    messages,
    isLoading: query.isLoading,
    isFetchingOlder: isFetchingNextPage,
    hasMore: hasNextPage,
    loadOlder: async () => {
      if (!hasNextPage || isFetchingNextPage) return;
      // Loading a page would cancel a refetch, and what it was catching up on.
      // Asks the cache: a refetch that just started hasn't rendered yet
      const state = queryClient.getQueryState(chatKeys.messages(chatId));
      if (state?.fetchStatus === "fetching") await refetch({ cancelRefetch: false });
      await fetchNextPage({ cancelRefetch: false });
    },
  };
}
