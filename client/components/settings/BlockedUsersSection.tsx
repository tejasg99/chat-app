"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { useAuthStore } from "@/stores/authStore";
import type { ApiResponse, IUserSummary } from "@/types";
import { UserAvatar } from "@/components/user/UserAvatar";
import { Skeleton } from "@/components/ui/skeleton";
import { SettingsSection, quietButtonClass } from "./SettingsSection";

export const blockedUsersKey = ["users", "me", "blocked"] as const;

export function BlockedUsersSection() {
  const queryClient = useQueryClient();
  const updateUser = useAuthStore((s) => s.updateUser);
  // Refetch whenever the block list changes (here, in a chat, or on another device)
  const blockedIds = useAuthStore((s) => s.user?.blockedUsers.join(",") ?? "");
  const [busy, setBusy] = useState<string | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: [...blockedUsersKey, blockedIds],
    queryFn: async () => {
      const { data } =
        await api.get<ApiResponse<IUserSummary[]>>("/users/me/blocked");
      return data.data ?? [];
    },
  });

  async function unblock(user: IUserSummary) {
    setBusy(user._id);
    try {
      const { data } = await api.delete<
        ApiResponse<{ blockedUsers: string[] }>
      >(`/users/block/${user._id}`);
      if (data.data) updateUser({ blockedUsers: data.data.blockedUsers });
      void queryClient.invalidateQueries({ queryKey: blockedUsersKey });
    } catch (error) {
      toast.error(apiErrorMessage(error, `Couldn't unblock ${user.name}.`));
    } finally {
      setBusy(null);
    }
  }

  return (
    <SettingsSection
      id="blocked"
      title="Blocked people"
      description="People you've blocked can't message you, and you can't message them."
    >
      {isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full rounded-lg bg-surface-container" />
          <Skeleton className="h-10 w-full rounded-lg bg-surface-container" />
        </div>
      ) : isError ? (
        <p className="text-sm text-destructive">Couldn&apos;t load the list.</p>
      ) : data && data.length > 0 ? (
        <ul className="divide-y divide-surface-container">
          {data.map((user) => (
            <li key={user._id} className="flex items-center gap-3 py-2">
              <UserAvatar name={user.name} avatar={user.avatar} size="sm" />
              <span className="flex-1 min-w-0 truncate text-sm text-foreground">
                {user.name}
              </span>
              <button
                type="button"
                onClick={() => void unblock(user)}
                disabled={busy === user._id}
                className={quietButtonClass}
              >
                {busy === user._id ? "Unblocking…" : "Unblock"}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          You haven&apos;t blocked anyone.
        </p>
      )}
    </SettingsSection>
  );
}
