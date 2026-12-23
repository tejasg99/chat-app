"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Eraser,
  Info,
  Lock,
  Timer,
  Trash2,
  MoreHorizontal,
  PanelRight,
  UserCheck,
  UserPlus,
  UserX,
} from "lucide-react";
import { format, isToday } from "date-fns";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { ApiResponse, IChat, IPublicUser } from "@/types";
import { useAuthStore } from "@/stores/authStore";
import { useOnlinePresence, useLastSeen } from "@/hooks/useOnlinePresence";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { useGroupFace } from "@/lib/groups";
import { clearChat, deleteChat, setChatTimer } from "@/lib/deleting";
import { TIMER_CHOICES, timerLabel, timerShort } from "@/lib/timer";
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
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDetailsPanel } from "./DetailsPanel";
import { turnOnEncryption } from "./EncryptionDetails";
import { turnOnGroupEncryption } from "./GroupEncryption";

interface ChatHeaderProps {
  chat: IChat;
}

function getHeaderInfo(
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
  const router = useRouter();

  const isDirect = chat.type === "direct";
  const { otherMember, ...direct } = getHeaderInfo(
    chat,
    currentUser?._id ?? "",
  );
  const group = useGroupFace(chat._id, chat);
  const { name, avatar } = isDirect ? direct : group;
  const isOnline = useOnlinePresence(isDirect ? otherMember : null);
  const lastSeen = useLastSeen(isDirect ? otherMember : null);

  const isAdmin = currentUser ? chat.admins.includes(currentUser._id) : false;
  const isBlocked =
    !!otherMember &&
    (currentUser?.blockedUsers ?? []).includes(otherMember._id);

  const timer = chat.disappearAfter ?? 0;
  // Either person in a direct chat (once it's accepted and nobody blocked), admins in groups
  const canChangeTimer = isDirect
    ? chat.request !== "incoming" &&
      !isBlocked &&
      !chat.blockedByOther &&
      !otherMember?.deleted
    : isAdmin;

  async function changeTimer(seconds: number) {
    if (seconds === timer) return;
    try {
      await setChatTimer(chat._id, seconds);
    } catch (error) {
      toast.error(
        apiErrorMessage(error, "Couldn't change the timer. Try again"),
      );
    }
  }

  async function clearOrDelete(kind: "clear" | "delete") {
    const question =
      kind === "clear"
        ? "Clear this chat? Its messages are removed from your devices only. Others still have them."
        : `Delete this chat? It's cleared and leaves your list until ${name} writes again. ${name} still has the messages.`;
    if (!window.confirm(question)) return;
    try {
      if (kind === "clear") {
        await clearChat(chat._id);
      } else {
        await deleteChat(chat._id);
        router.push("/chats");
      }
    } catch (error) {
      toast.error(apiErrorMessage(error, "That didn't work. Try again"));
    }
  }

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
        useAuthStore
          .getState()
          .updateUser({ blockedUsers: data.data.blockedUsers });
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
            <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <span className="truncate">{name}</span>
              {chat.encryptedAt && (
                <Lock
                  role="img"
                  aria-label="Encrypted chat"
                  className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground"
                />
              )}
            </span>
            {(status || timer > 0) && (
              <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                {timer > 0 && (
                  <span
                    className="flex shrink-0 items-center gap-0.5"
                    aria-label={`Messages disappear after ${timerLabel(timer)}`}
                    title={`Messages disappear after ${timerLabel(timer)}`}
                  >
                    <Timer
                      aria-hidden="true"
                      className="size-3.5 stroke-[1.5]"
                    />
                    {timerShort(timer)}
                    {status && <span aria-hidden="true">·</span>}
                  </span>
                )}
                {status && <span className="truncate">{status}</span>}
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
            {chat.canEncrypt && (
              <DropdownMenuItem
                onClick={() =>
                  void (isDirect ? turnOnEncryption(chat, name) : turnOnGroupEncryption(chat))
                }
              >
                <Lock />
                Turn on encryption
              </DropdownMenuItem>
            )}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={!canChangeTimer}>
                <Timer />
                Disappearing messages
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-60">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                  For new messages only. A screenshot or copy can still be kept.
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={String(timer)}
                  onValueChange={(v) => void changeTimer(Number(v))}
                >
                  {TIMER_CHOICES.map((choice) => (
                    <DropdownMenuRadioItem
                      key={choice.seconds}
                      value={String(choice.seconds)}
                    >
                      {choice.label}
                    </DropdownMenuRadioItem>
                  ))}
                  {/* A test timer the menu doesn't offer */}
                  {timer > 0 &&
                    !TIMER_CHOICES.some((c) => c.seconds === timer) && (
                      <DropdownMenuRadioItem value={String(timer)}>
                        {timerLabel(timer)}
                      </DropdownMenuRadioItem>
                    )}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void clearOrDelete("clear")}>
              <Eraser />
              Clear chat
            </DropdownMenuItem>
            {isDirect && (
              <DropdownMenuItem
                variant="destructive"
                onClick={() => void clearOrDelete("delete")}
              >
                <Trash2 />
                Delete chat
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
                  {isBlocked
                    ? `Unblock ${otherMember.name}`
                    : `Block ${otherMember.name}`}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {!isDirect && isAdmin && (
        <AddMembersModal
          open={showAddMembers}
          onOpenChange={setShowAddMembers}
          chat={chat}
        />
      )}
    </>
  );
}
