"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Info,
  MoreHorizontal,
  PanelRight,
  UserCheck,
  UserPlus,
  UserX,
} from "lucide-react";
import { format, isToday } from "date-fns";
import { toast } from "sonner";

import { ApiResponse, IChat, IPublicUser } from "@/types";
import { useAuthStore } from "@/stores/authStore";
import { useOnlinePresence, useLastSeen } from "@/hooks/useOnlinePresence";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { UserAvatar } from "@/components/user/UserAvatar";
import { AddMembersModal } from "@/components/modals/AddMembersModal";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDetailsPanel } from "./DetailsPanel";

interface ChatHeaderProps {
  chat: IChat;
}

function getHeaderInfo(
  chat: IChat,
  currentUserId: string,
): { name: string; avatar?: string; otherMember?: IPublicUser } {
  if (chat.type === "group") {
    return { name: chat.name ?? "Group", avatar: chat.avatar };
  }
  const other = chat.members.find((m) => m._id !== currentUserId);
  return {
    name: other?.name ?? "Unknown",
    avatar: other?.avatar,
    otherMember: other,
  };
}

function lastSeenText(iso: string): string {
  const date = new Date(iso);
  return isToday(date)
    ? `Last seen at ${format(date, "HH:mm")}`
    : `Last seen ${format(date, "MMM d, HH:mm")}`;
}

export function ChatHeader({ chat }: ChatHeaderProps) {
  const currentUser = useAuthStore((s) => s.user);
  const details = useDetailsPanel();
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);

  const { name, avatar, otherMember } = getHeaderInfo(chat, currentUser?._id ?? "");
  const isDirect = chat.type === "direct";
  const isOnline = useOnlinePresence(isDirect ? otherMember : null);
  const lastSeen = useLastSeen(isDirect ? otherMember : null);

  const isAdmin = currentUser ? chat.admins.includes(currentUser._id) : false;
  const isBlocked =
    !!otherMember && (currentUser?.blockedUsers ?? []).includes(otherMember._id);

  const status = !isDirect
    ? `${chat.members.length} members`
    : otherMember?.deleted
      ? "Account deleted"
      : isOnline
        ? "Online"
        : lastSeen
          ? lastSeenText(lastSeen)
          : chat.request === "incoming"
            ? "Message request"
            : chat.request === "outgoing"
              ? "Request sent"
              : null; // Private: saying "Offline" could be wrong

  async function toggleBlock() {
    if (!otherMember) return;
    if (
      !isBlocked &&
      !window.confirm(
        `Block ${otherMember.name}? Neither of you will be able to send messages here.`,
      )
    ) {
      return;
    }
    setBlockBusy(true);
    try {
      const url = `/users/block/${otherMember._id}`;
      const { data } = isBlocked
        ? await api.delete<ApiResponse<{ blockedUsers: string[] }>>(url)
        : await api.post<ApiResponse<{ blockedUsers: string[] }>>(url);
      if (data.data)
        useAuthStore.getState().updateUser({ blockedUsers: data.data.blockedUsers });
    } catch (error) {
      toast.error(apiErrorMessage(error, "That didn't work. Try again"));
    } finally {
      setBlockBusy(false);
    }
  }

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-sidebar px-2 md:px-4">
        <Button variant="ghost" size="icon" asChild className="md:hidden">
          <Link href="/chats" aria-label="Back to chats">
            <ArrowLeft />
          </Link>
        </Button>

        <button
          type="button"
          onClick={() => details.setOpen(true)}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 pr-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={isDirect ? `View ${name}'s profile` : "View group info"}
        >
          <UserAvatar
            name={name}
            avatar={avatar}
            isOnline={isDirect && isOnline}
            size="sm"
          />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-foreground">
              {name}
            </span>
            {status && (
              <span className="block truncate text-xs text-muted-foreground">
                {status}
              </span>
            )}
          </span>
        </button>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => details.setOpen(!details.open)}
              aria-pressed={details.open}
              aria-label="Details"
              className="aria-pressed:bg-raised aria-pressed:text-foreground"
            >
              <PanelRight />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {details.open ? "Hide details" : "Show details"}
          </TooltipContent>
        </Tooltip>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="More options">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem onClick={() => details.setOpen(true)}>
              <Info />
              {isDirect ? "View profile" : "Group info"}
            </DropdownMenuItem>
            {!isDirect && isAdmin && (
              <DropdownMenuItem onClick={() => setShowAddMembers(true)}>
                <UserPlus />
                Add members
              </DropdownMenuItem>
            )}
            {isDirect && otherMember && !otherMember.deleted && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant={isBlocked ? "default" : "destructive"}
                  onClick={() => void toggleBlock()}
                  disabled={blockBusy}
                >
                  {isBlocked ? <UserCheck /> : <UserX />}
                  {isBlocked ? `Unblock ${otherMember.name}` : `Block ${otherMember.name}`}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {!isDirect && isAdmin && (
        <AddMembersModal open={showAddMembers} onOpenChange={setShowAddMembers} chat={chat} />
      )}
    </>
  );
}
