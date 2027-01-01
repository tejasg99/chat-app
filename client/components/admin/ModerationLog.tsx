"use client";

import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import api from "@/lib/axios";
import type { ApiResponse, IModerationLogEntry } from "@/types";
import { Skeleton } from "@/components/ui/skeleton";

export const moderationLogKey = ["admin", "log"] as const;

const VERB: Record<IModerationLogEntry["action"], string> = {
  user_banned: "banned",
  user_unbanned: "unbanned",
  report_status_changed: "updated",
  reporter_revealed: "opened the reporter's email on",
  chat_viewed: "read the chat",
  user_chats_viewed: "listed the chats of",
};

/** Who did what, when and why: the append-only moderation log (S33). */
export function ModerationLog() {
  const { data, isLoading, isError } = useQuery({
    queryKey: moderationLogKey,
    queryFn: async () => {
      const { data } = await api.get<
        ApiResponse<{ entries: IModerationLogEntry[]; total: number }>
      >("/admin/log", { params: { limit: 100 } });
      return data.data!;
    },
  });

  if (isLoading) return <Skeleton className="h-24 w-full rounded-2xl" />;
  if (isError) {
    return <p className="text-sm text-destructive">Couldn&apos;t load the log. Reload to try again</p>;
  }
  if (!data?.entries.length) {
    return <p className="text-sm text-muted-foreground">No moderation actions yet.</p>;
  }

  return (
    <ol aria-label="Moderation log" className="divide-y divide-border rounded-2xl border border-border bg-card">
      {data.entries.map((entry) => (
        <li key={entry._id} className="px-5 py-3 text-sm">
          <p className="text-foreground">
            <span className="font-medium">{entry.actor.name}</span> {VERB[entry.action]}{" "}
            <span className="font-medium">{entry.targetLabel || "a deleted item"}</span>
            {entry.detail && <span className="text-muted-foreground"> · {entry.detail}</span>}
          </p>
          {entry.reason && <p className="mt-0.5 text-muted-foreground">“{entry.reason}”</p>}
          <time dateTime={entry.createdAt} className="mt-0.5 block text-xs text-muted-foreground">
            {format(new Date(entry.createdAt), "d MMM yyyy, HH:mm")}
          </time>
        </li>
      ))}
    </ol>
  );
}
