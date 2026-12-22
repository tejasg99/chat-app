"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { format } from "date-fns";
import { toast } from "sonner";
import { Flag, UserCheck, UserX } from "lucide-react";

import api from "@/lib/axios";
import { useAuthStore } from "@/stores/authStore";
import { usePresenceStore } from "@/stores/presenceStore";
import { ApiResponse, IUserProfile } from "@/types";
import { UserAvatar } from "./UserAvatar";
import { ReportModal } from "@/components/modals/ReportModal";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

interface ProfilePanelProps {
  userId: string;
}

/** A person's profile, shown in the conversation's details panel. */
export function ProfilePanel({ userId }: ProfilePanelProps) {
  const currentUser = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);
  const queryClient = useQueryClient();
  // Profiles open from chats, so this is a contact: live presence is authoritative
  const online = usePresenceStore((s) => s.onlineUsers.has(userId));
  const [showReport, setShowReport] = useState(false);
  const [blockLoading, setBlockLoading] = useState(false);

  const isBlocked = currentUser?.blockedUsers?.includes(userId) ?? false;
  const isSelf = currentUser?._id === userId;

  // ── Fetch target user profile ─────────────────────────────────────────────
  const {
    data: profile,
    isLoading,
    error,
  } = useQuery({
    queryKey: ["user-profile", userId],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<IUserProfile>>(`/users/${userId}`);
      if (!data.data) throw new Error(data.message);
      return data.data;
    },
    enabled: !!userId,
  });

  useEffect(() => {
    if (error) {
      toast.error("Couldn't load this profile. Try again");
    }
  }, [error]);

  // ── Block / unblock ───────────────────────────────────────────────────────
  async function handleBlockToggle() {
    if (!currentUser) return;
    setBlockLoading(true);
    try {
      const url = `/users/block/${userId}`;
      const { data } = isBlocked
        ? await api.delete<ApiResponse<{ blockedUsers: string[] }>>(url)
        : await api.post<ApiResponse<{ blockedUsers: string[] }>>(url);
      if (data.data) updateUser({ blockedUsers: data.data.blockedUsers });
      // A block hides last seen both ways
      void queryClient.invalidateQueries({ queryKey: ["user-profile", userId] });
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message ?? "That didn't work. Try again";
      toast.error(message);
    } finally {
      setBlockLoading(false);
    }
  }


  return (
    <>
      <div className="px-4 pt-6 pb-6">
        {isLoading ? (
          <div className="flex flex-col items-center gap-3" aria-hidden="true">
            <Skeleton className="size-20 rounded-full" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-20" />
          </div>
        ) : profile ? (
          <>
            <div className="flex flex-col items-center text-center">
              <UserAvatar
                name={profile.name}
                avatar={profile.avatar}
                isOnline={!isSelf && online}
                size="xl"
                className="[--avatar-ring:var(--sidebar)]"
              />
              <h3 className="mt-3 font-heading text-lg font-semibold text-foreground">
                {profile.name}
                {isSelf && <span className="font-sans text-sm font-normal text-muted-foreground"> (you)</span>}
              </h3>
              {/* Nothing when it's private: "Offline" could be wrong */}
              {!isSelf && (online || profile.lastSeen) && (
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {online ? "Online" : "Offline"}
                </p>
              )}
            </div>

            <dl className="mt-6 divide-y divide-border rounded-xl border border-border empty:hidden">
              {!isSelf && !online && profile.lastSeen && (
                <div className="px-3 py-2.5">
                  <dt className="text-xs text-muted-foreground">Last seen</dt>
                  <dd className="text-sm text-foreground">
                    {format(new Date(profile.lastSeen), "MMM d, yyyy, HH:mm")}
                  </dd>
                </div>
              )}
              {profile.createdAt && (
                <div className="px-3 py-2.5">
                  <dt className="text-xs text-muted-foreground">Member since</dt>
                  <dd className="text-sm text-foreground">
                    {format(new Date(profile.createdAt), "MMMM yyyy")}
                  </dd>
                </div>
              )}
            </dl>

            {!isSelf && (
              <div className="mt-4 flex flex-col gap-1">
                <Button
                  variant={isBlocked ? "ghost" : "destructive-ghost"}
                  onClick={handleBlockToggle}
                  disabled={blockLoading}
                  className="justify-start px-3"
                >
                  {isBlocked ? <UserCheck /> : <UserX />}
                  {blockLoading
                    ? isBlocked
                      ? "Unblocking…"
                      : "Blocking…"
                    : isBlocked
                      ? `Unblock ${profile.name}`
                      : `Block ${profile.name}`}
                </Button>
                <Button
                  variant="destructive-ghost"
                  onClick={() => setShowReport(true)}
                  className="justify-start px-3"
                >
                  <Flag />
                  Report {profile.name}
                </Button>
              </div>
            )}
          </>
        ) : null}
      </div>

      {profile && (
        <ReportModal
          open={showReport}
          onOpenChange={setShowReport}
          targetType="user"
          targetId={profile._id}
          targetLabel={profile.name}
        />
      )}
    </>
  );
}
