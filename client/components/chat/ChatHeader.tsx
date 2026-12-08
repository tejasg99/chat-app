"use client";

import { useState } from "react";
import {
  ArrowLeft,
  Users,
  UserPlus,
  MoreVertical,
  Info,
  UserX,
  UserCheck,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { toast } from "sonner";

import { ApiResponse, IChat, IPublicUser } from "@/types";
import { useAuthStore } from "@/stores/authStore";
import { useOnlinePresence, useLastSeen } from "@/hooks/useOnlinePresence";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { UserAvatar } from "@/components/user/UserAvatar";
import { AddMembersModal } from "@/components/modals/AddMembersModal";
import { ProfilePanel } from "@/components/user/ProfilePanel";
import { GroupDetails } from "./GroupDetails";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

interface ChatHeaderProps {
  chat: IChat;
}

function getHeaderInfo(
  chat: IChat,
  currentUserId: string,
): { name: string; avatar?: string; otherMember?: IPublicUser } {
  if (chat.type === "group") {
    return { name: chat.name ?? "Group Chat", avatar: chat.avatar };
  }
  const other = chat.members.find((m) => m._id !== currentUserId);
  return {
    name: other?.name ?? "Unknown",
    avatar: other?.avatar,
    otherMember: other,
  };
}

const menuItem = `
  gap-2.5 px-3 py-2.5 rounded-lg
  text-sm text-foreground
  hover:bg-surface-container-low
  cursor-pointer
`;

export function ChatHeader({ chat }: ChatHeaderProps) {
  const router = useRouter();
  const currentUser = useAuthStore((s) => s.user);

  const [showAddMembers, setShowAddMembers] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [profileUserId, setProfileUserId] = useState<string | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);

  const { name, avatar, otherMember } = getHeaderInfo(
    chat,
    currentUser?._id ?? "",
  );

  const isOnline = useOnlinePresence(
    chat.type === "direct" ? otherMember : null,
  );
  const lastSeen = useLastSeen(chat.type === "direct" ? otherMember : null);

  const isAdmin = currentUser ? chat.admins.includes(currentUser._id) : false;
  const isBlocked =
    !!otherMember &&
    (currentUser?.blockedUsers ?? []).includes(otherMember._id);

  function openProfile(userId: string) {
    setShowDetails(false);
    setProfileUserId(userId);
  }

  function openInfo() {
    if (chat.type === "direct" && otherMember) openProfile(otherMember._id);
    else setShowDetails(true);
  }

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
      toast.error(apiErrorMessage(error, "That didn't work. Try again."));
    } finally {
      setBlockBusy(false);
    }
  }

  return (
    <>
      <header className="shrink-0 flex items-center gap-3 px-4 py-3 bg-surface-container-low">
        {/* Back — mobile only */}
        <button
          onClick={() => router.push("/chats")}
          className="md:hidden w-8 h-8 rounded-full flex items-center justify-center hover:bg-surface-container text-muted-foreground hover:text-foreground transition-smooth shrink-0"
          aria-label="Back"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>

        <button
          onClick={openInfo}
          className="shrink-0 rounded-full transition-smooth hover:opacity-80"
          aria-label={chat.type === "group" ? "Group info" : "View profile"}
        >
          <UserAvatar
            name={name}
            avatar={avatar}
            isOnline={chat.type === "direct" ? isOnline : false}
            size="md"
          />
        </button>

        <div className="flex-1 min-w-0">
          <button onClick={openInfo} className="text-left w-full">
            <h2 className="font-heading text-sm font-semibold text-foreground truncate hover:text-brand-primary transition-smooth">
              {name}
            </h2>
          </button>
          <p className="text-xs text-muted-foreground truncate">
            {chat.type === "group" ? (
              <button
                onClick={() => setShowDetails(true)}
                className="flex items-center gap-1 hover:text-foreground transition-smooth"
              >
                <Users className="w-3 h-3" />
                {chat.members.length} members
              </button>
            ) : otherMember?.deleted ? (
              "Account deleted"
            ) : isOnline ? (
              <span className="text-green-500 font-medium">Online</span>
            ) : lastSeen ? (
              `Last seen ${format(new Date(lastSeen), "MMM d, h:mm a")}`
            ) : (
              "Offline"
            )}
          </p>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="w-8 h-8 rounded-full shrink-0 flex items-center justify-center hover:bg-surface-container text-muted-foreground hover:text-foreground transition-smooth"
              aria-label="More options"
            >
              <MoreVertical className="w-4 h-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-52 bg-surface-container-lowest border-0 shadow-ambient rounded-xl"
          >
            {chat.type === "direct" && otherMember && (
              <>
                <DropdownMenuItem
                  onClick={() => openProfile(otherMember._id)}
                  className={menuItem}
                >
                  <Info className="w-4 h-4 text-muted-foreground" />
                  View profile
                </DropdownMenuItem>
                {!otherMember.deleted && (
                  <>
                    <DropdownMenuSeparator className="bg-surface-container-high mx-2" />
                    <DropdownMenuItem
                      onClick={() => void toggleBlock()}
                      disabled={blockBusy}
                      className={`${menuItem} ${isBlocked ? "" : "text-destructive"}`}
                    >
                      {isBlocked ? (
                        <UserCheck className="w-4 h-4" />
                      ) : (
                        <UserX className="w-4 h-4" />
                      )}
                      {isBlocked
                        ? `Unblock ${otherMember.name}`
                        : `Block ${otherMember.name}`}
                    </DropdownMenuItem>
                  </>
                )}
              </>
            )}

            {chat.type === "group" && (
              <>
                <DropdownMenuItem
                  onClick={() => setShowDetails(true)}
                  className={menuItem}
                >
                  <Info className="w-4 h-4 text-muted-foreground" />
                  Group info
                </DropdownMenuItem>
                {isAdmin && (
                  <DropdownMenuItem
                    onClick={() => setShowAddMembers(true)}
                    className={menuItem}
                  >
                    <UserPlus className="w-4 h-4 text-muted-foreground" />
                    Add members
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {/* ── Group details ── */}
      {chat.type === "group" && (
        <Sheet open={showDetails} onOpenChange={setShowDetails}>
          <SheetContent
            side="right"
            className="w-80 bg-surface-container-lowest border-0 shadow-ambient p-0"
          >
            <SheetHeader className="px-6 pt-6 pb-2">
              <SheetTitle className="font-heading text-base font-semibold text-foreground">
                Group info
              </SheetTitle>
            </SheetHeader>
            <GroupDetails
              chat={chat}
              onOpenProfile={openProfile}
              onAddMembers={() => {
                setShowDetails(false);
                setShowAddMembers(true);
              }}
            />
          </SheetContent>
        </Sheet>
      )}

      {/* ── Profile panel ── */}
      {profileUserId && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/20 backdrop-blur-sm"
            aria-hidden="true"
            onClick={() => setProfileUserId(null)}
          />
          <div className="fixed right-0 top-0 h-full z-50">
            <ProfilePanel
              userId={profileUserId}
              onClose={() => setProfileUserId(null)}
            />
          </div>
        </>
      )}

      {chat.type === "group" && isAdmin && (
        <AddMembersModal
          open={showAddMembers}
          onOpenChange={setShowAddMembers}
          chat={chat}
        />
      )}
    </>
  );
}
