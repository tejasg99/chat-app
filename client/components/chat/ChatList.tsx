"use client";

import { useState, useEffect } from "react";
import {
  LogOut,
  MessageSquare,
  Moon,
  Search,
  Settings,
  ShieldAlert,
  Shuffle,
  SquarePen,
  Sun,
  Users,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { signOut } from "@/lib/auth";
import { IChat } from "@/types";
import { useChats } from "@/hooks/useChats";
import { useInvites } from "@/hooks/useInvites";
import { faceOf } from "@/lib/groups";
import { useGroupStore } from "@/stores/groupStore";
import { useAuth } from "@/hooks/useAuth";
import { useTheme } from "@/hooks/useTheme";
import { ChatListItem } from "./ChatListItem";
import { RequestsList, RequestsRow } from "./Requests";
import { UserAvatar } from "@/components/user/UserAvatar";
import { Wordmark } from "@/components/brand/Wordmark";
import { NewDirectChatModal } from "@/components/modals/NewDirectChatModal";
import { NewGroupChatModal } from "@/components/modals/NewGroupChatModal";
import { RandomMatchModal } from "@/components/modals/RandomMatchModal";
import { ChatListSkeleton } from "@/components/skeletons/ChatListSkeleton";
import { EmptyChats } from "@/components/empty-states/EmptyChats";
import { NotificationPrompt } from "./NotificationPrompt";
import { VerifyEmailPrompt } from "./VerifyEmailPrompt";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

export function ChatList() {
  const { user } = useAuth();
  const { data, isLoading, error } = useChats();
  const { data: invites = [] } = useInvites();
  // Strangers' messages wait in Requests, apart from your chats
  const requests = (data ?? []).filter((c) => c.request === "incoming");
  const chats: IChat[] = (data ?? []).filter((c) => c.request !== "incoming");
  const [showRequests, setShowRequests] = useState(false);
  const waiting = requests.length + invites.length;
  const { isDark, toggleTheme } = useTheme();
  const [search, setSearch] = useState("");
  const [showDirectModal, setShowDirectModal] = useState(false);
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [showMatchModal, setShowMatchModal] = useState(false);
  const router = useRouter();

  useEffect(() => {
    if (error) toast.error("Couldn't load your chats. Check your connection");
  }, [error]);

  const faces = useGroupStore((s) => s.faces);
  const term = search.trim().toLowerCase();
  const filtered = chats.filter((chat) => {
    if (!term) return true;
    if (chat.type === "group") {
      return faceOf(chat, faces[chat._id]).name.toLowerCase().includes(term);
    }
    const other = chat.members.find((m) => m._id !== user?._id);
    return other?.name.toLowerCase().includes(term);
  });

  function renderListBody() {
    if (isLoading) return <ChatListSkeleton count={7} />;

    if (chats.length === 0 && !term) {
      return (
        <EmptyChats
          onNewChat={() => setShowDirectModal(true)}
          onRandomMatch={() => setShowMatchModal(true)}
        />
      );
    }

    if (filtered.length === 0) {
      return (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">
          No chats match &ldquo;{search.trim()}&rdquo;
        </p>
      );
    }

    return (
      <ul className="flex flex-col gap-0.5" aria-label="Chats">
        {filtered.map((chat) => (
          <li key={chat._id}>
            <ChatListItem chat={chat} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <aside className="flex h-full w-full flex-col bg-sidebar">
        {/* Header */}
        <div className="flex h-14 shrink-0 items-center justify-between pr-2 pl-4">
          <Wordmark />

          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label="New chat">
                    <SquarePen />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">New chat</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setShowDirectModal(true)}>
                <MessageSquare />
                New message
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowGroupModal(true)}>
                <Users />
                New group
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowMatchModal(true)}>
                <Shuffle />
                Random match
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Search */}
        <div className="shrink-0 px-4 pb-3">
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 stroke-[1.5] text-muted-foreground"
            />
            <Input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setShowRequests(false);
              }}
              placeholder="Search"
              aria-label="Search chats"
              className="h-9 border-transparent bg-raised pl-9 pointer-coarse:h-11"
            />
          </div>
        </div>

        <VerifyEmailPrompt />
        <NotificationPrompt />

        {/* List */}
        <div className="flex-1 overflow-y-auto px-2 pb-2">
          {showRequests ? (
            <RequestsList
              chats={requests}
              invites={invites}
              onBack={() => setShowRequests(false)}
            />
          ) : (
            <>
              {waiting > 0 && !term && (
                <RequestsRow count={waiting} onOpen={() => setShowRequests(true)} />
              )}
              {renderListBody()}
            </>
          )}
        </div>

        {/* You */}
        {user && (
          <div className="shrink-0 border-t border-border p-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-12 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-raised"
                >
                  <UserAvatar name={user.name} avatar={user.avatar} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {user.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {user.email}
                    </span>
                  </span>
                  <Settings
                    aria-hidden="true"
                    className="size-4 shrink-0 stroke-[1.5] text-muted-foreground"
                  />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top" className="w-64">
                <DropdownMenuItem onClick={() => router.push("/settings")}>
                  <Settings />
                  Settings
                </DropdownMenuItem>
                {user.role === "admin" && (
                  <DropdownMenuItem onClick={() => router.push("/admin/reports")}>
                    <ShieldAlert />
                    Moderation
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={toggleTheme}>
                  {isDark ? <Sun /> : <Moon />}
                  {isDark ? "Light theme" : "Dark theme"}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void signOut()}>
                  <LogOut />
                  Sign out
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => void signOut({ everywhere: true })}
                >
                  <LogOut />
                  Sign out of all devices
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </aside>

      <NewDirectChatModal
        open={showDirectModal}
        onOpenChange={setShowDirectModal}
      />
      <NewGroupChatModal
        open={showGroupModal}
        onOpenChange={setShowGroupModal}
      />
      <RandomMatchModal open={showMatchModal} onOpenChange={setShowMatchModal} />
    </>
  );
}
