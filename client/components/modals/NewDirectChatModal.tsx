"use client";

import { useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useDebounce } from "use-debounce";
import { toast } from "sonner";

import api from "@/lib/axios";
import { ApiResponse, IChat, ISearchUser } from "@/types";
import { chatCache } from "@/lib/chatCache";
import { useAuthStore } from "@/stores/authStore";
import { usePresenceStore } from "@/stores/presenceStore";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PeopleSearch, PersonRow, ResultsNote } from "./parts";
import { useQuery, useQueryClient } from "@tanstack/react-query";

interface NewDirectChatModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function NewDirectChatModal({
  open,
  onOpenChange,
}: NewDirectChatModalProps) {
  const router = useRouter();
  const currentUser = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  // Subscribe to the set (not the stable isOnline function) so this re-renders
  const onlineUsers = usePresenceStore((s) => s.onlineUsers);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState<string | null>(null);
  const [debouncedSearch] = useDebounce(search, 350);

  // ── Search users ──────────────────────────────────────────────────────────
  const { data: users = [], isFetching } = useQuery({
    queryKey: ["user-search", debouncedSearch],
    queryFn: async () => {
      if (!debouncedSearch.trim()) return [];
      const { data } = await api.get<ApiResponse<ISearchUser[]>>(
        `/users/search?q=${encodeURIComponent(debouncedSearch)}`,
      );
      return data.data ?? [];
    },
    enabled: debouncedSearch.trim().length > 0,
  });

  // Filter out self and blocked users
  const filteredUsers = users.filter(
    (u) =>
      u._id !== currentUser?._id && !currentUser?.blockedUsers?.includes(u._id),
  );

  // ── Create or open direct chat ────────────────────────────────────────────
  const handleSelectUser = useCallback(
    async (targetUser: ISearchUser) => {
      setCreating(targetUser._id);
      try {
        const { data } = await api.post<ApiResponse<IChat>>("/chats/direct", {
          targetUserId: targetUser._id,
        });
        if (!data.data) throw new Error(data.message);

        // The server already subscribed our sockets to the chat's room
        const chat = data.data;
        chatCache(queryClient).upsertChat(chat);

        onOpenChange(false);
        setSearch("");
        router.push(`/chats/${chat._id}`);
      } catch (err: unknown) {
        const message =
          (err as { response?: { data?: { message?: string } } })?.response
            ?.data?.message ?? "Couldn't start the chat. Try again";
        toast.error(message);
      } finally {
        setCreating(null);
      }
    },
    [queryClient, onOpenChange, router],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
          <DialogDescription>Find someone by name, or by their full email address</DialogDescription>
        </DialogHeader>

        <PeopleSearch value={search} onChange={setSearch} loading={isFetching} autoFocus />

        <div className="-mx-2 max-h-72 min-h-24 overflow-y-auto">
          {!debouncedSearch.trim() ? (
            <ResultsNote>Results show up as you type</ResultsNote>
          ) : filteredUsers.length === 0 && !isFetching ? (
            <ResultsNote>No one matches &ldquo;{debouncedSearch.trim()}&rdquo;</ResultsNote>
          ) : (
            filteredUsers.map((u) => (
              <PersonRow
                key={u._id}
                user={u}
                online={onlineUsers.has(u._id) || u.isOnline}
                busy={creating === u._id}
                onClick={() => void handleSelectUser(u)}
              />
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
