"use client";

import { useQuery } from "@tanstack/react-query";
import api from "@/lib/axios";
import { inviteKeys } from "@/lib/chatCache";
import type { ApiResponse, IGroupInvite } from "@/types";

/** Groups you've been asked into and haven't answered. Kept current by socket events. */
export function useInvites() {
  return useQuery({
    queryKey: inviteKeys.list,
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<IGroupInvite[]>>("/chats/invites");
      return data.data ?? [];
    },
    staleTime: Infinity,
  });
}
