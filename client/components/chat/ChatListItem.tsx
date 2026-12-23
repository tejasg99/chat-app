"use client";

import Link from "next/link";
import { ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { IChat, IPublicUser } from "@/types";
import { UserAvatar } from "@/components/user/UserAvatar";
import { useAuthStore } from "@/stores/authStore";
import { useChatStore } from "@/stores/chatStore";
import { useOnlinePresence } from "@/hooks/useOnlinePresence";
import { useGroupFace } from "@/lib/groups";
import { messagePreview } from "@/lib/notifications";
import { useReadable } from "@/hooks/useReadable";
import { shortAge } from "@/lib/dates";

interface ChatListItemProps {
  chat: IChat;
}

function getChatDisplayInfo(
  chat: IChat,
  currentUserId: string,
): { name: string; avatar?: string; otherMember?: IPublicUser } {
  const other = chat.members.find((m) => m._id !== currentUserId);
  return {
    name: other?.name ?? "Unknown",
    avatar: other?.avatar,
    otherMember: other,
  };
}

export function ChatListItem({ chat }: ChatListItemProps) {
  const currentUser = useAuthStore((s) => s.user);
  const isActive = useChatStore((s) => s.activeChatId === chat._id);
  const { otherMember, ...direct } = getChatDisplayInfo(
    chat,
    currentUser?._id ?? "",
  );
  const group = useGroupFace(chat._id, chat);
  const { name, avatar } = chat.type === "group" ? group : direct;
  const otherOnline = useOnlinePresence(otherMember);
  const lastMsg = useReadable(chat.lastMessage);

  if (!currentUser) return null;

  const online = chat.type === "direct" && otherOnline;
  // Counted by the server, kept live by socket events
  const unreadCount = chat.unreadCount ?? 0;
  const unread = unreadCount > 0;

  const isPhoto = lastMsg?.type === "image" && !lastMsg.isDeleted;
  const mine = lastMsg?.sender?._id === currentUser._id && lastMsg.type !== "system";
  const preview = lastMsg ? messagePreview(lastMsg, currentUser._id) : null;
  const age = lastMsg?.createdAt ? shortAge(new Date(lastMsg.createdAt)) : null;

  return (
    <Link
      href={`/chats/${chat._id}`}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "relative flex h-16 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
        isActive ? "bg-raised" : "hover:bg-raised/60",
      )}
    >
      {isActive && (
        <span
          aria-hidden="true"
          className="absolute top-1/2 left-0 h-6 w-1 -translate-y-1/2 rounded-r-full bg-primary"
        />
      )}

      <UserAvatar
        name={name}
        avatar={avatar}
        isOnline={online}
        size="md"
        className={isActive ? "[--avatar-ring:var(--raised)]" : undefined}
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {name}
          </span>
          {age && (
            <span
              className={cn(
                "shrink-0 text-xs tabular-nums",
                unread ? "text-accent-ink" : "text-muted-foreground",
              )}
            >
              {age}
            </span>
          )}
        </div>

        <div className="mt-0.5 flex items-center justify-between gap-2">
          <span
            className={cn(
              "flex min-w-0 items-center gap-1 truncate text-sm",
              unread ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {mine && <span className="shrink-0">You:</span>}
            {isPhoto && (
              <ImageIcon
                aria-hidden="true"
                className="size-4 shrink-0 stroke-[1.5]"
              />
            )}
            <span className="truncate">{preview ?? "No messages yet"}</span>
          </span>

          {unread && (
            <span
              className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground tabular-nums"
              aria-label={`${unreadCount} unread`}
            >
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}
