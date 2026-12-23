"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, X } from "lucide-react";

import type { IChat } from "@/types";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { ProfilePanel } from "@/components/user/ProfilePanel";
import { AddMembersModal } from "@/components/modals/AddMembersModal";
import { GroupDetails } from "./GroupDetails";
import { EncryptionDetails, MemberSecurity } from "./EncryptionDetails";

/** Wide enough for list · conversation · details side by side */
export const WIDE_QUERY = "(min-width: 1280px)";

/** Open state and actions for the panel, for the header and members list. */
export function useDetailsPanel() {
  const wide = useMediaQuery(WIDE_QUERY);
  const open = useUiStore((s) => (wide ? s.pinned : s.overlay));
  const profileId = useUiStore((s) => s.profileId);
  const setOpen = useUiStore((s) => s.setOpen);
  const showProfile = useUiStore((s) => s.showProfile);
  const showChat = useUiStore((s) => s.showChat);
  return {
    wide,
    open,
    profileId,
    setOpen: (next: boolean) => setOpen(wide, next),
    showProfile: (userId: string) => showProfile(wide, userId),
    showChat,
  };
}

/**
 * The third pane: who you're talking to. A person's profile in a DM; name,
 * photo and members in a group, with any member's profile one step in.
 * Beside the conversation on wide screens, a sheet over it otherwise.
 */
export function DetailsPanel({ chat }: { chat: IChat }) {
  const me = useAuthStore((s) => s.user);
  const { wide, open, profileId, setOpen, showProfile, showChat } = useDetailsPanel();
  const [showAddMembers, setShowAddMembers] = useState(false);

  // A new chat starts on its own details, and the overlay doesn't follow you
  useEffect(() => {
    showChat();
    return () => {
      useUiStore.setState({ overlay: false });
    };
  }, [chat._id, showChat]);

  const isGroup = chat.type === "group";
  const other = chat.members.find((m) => m._id !== me?._id);
  const personId = profileId ?? (isGroup ? null : (other?._id ?? null));
  const member = chat.members.find((m) => m._id === profileId);
  const title = personId ? (isGroup ? "Member" : "Profile") : "Group info";
  const isAdmin = !!me && chat.admins.includes(me._id);

  const body = (
    <>
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-border px-2">
        {isGroup && profileId ? (
          <Button variant="ghost" size="icon" onClick={showChat} aria-label="Back to group info">
            <ArrowLeft />
          </Button>
        ) : (
          <span className="w-2" />
        )}
        <h2 className="flex-1 truncate text-sm font-medium text-foreground">{title}</h2>
        <Button variant="ghost" size="icon" onClick={() => setOpen(false)} aria-label="Close details">
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {personId ? (
          <>
            <ProfilePanel key={personId} userId={personId} />
            {!isGroup && other && !other.deleted && !chat.request && (
              <EncryptionDetails chat={chat} peer={other} />
            )}
            {isGroup && chat.encryptedAt && member && member._id !== me?._id && (
              <MemberSecurity peer={member} />
            )}
          </>
        ) : (
          <GroupDetails
            chat={chat}
            onOpenProfile={showProfile}
            onAddMembers={() => setShowAddMembers(true)}
          />
        )}
      </div>
    </>
  );

  return (
    <>
      {wide ? (
        open && (
          <aside
            aria-label="Details"
            className="flex h-full w-80 shrink-0 animate-rise flex-col border-l border-border bg-sidebar"
          >
            {body}
          </aside>
        )
      ) : (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent
            side="right"
            showCloseButton={false}
            className="gap-0 bg-sidebar p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-80"
          >
            <SheetTitle className="sr-only">{title}</SheetTitle>
            <SheetDescription className="sr-only">
              Details for this conversation
            </SheetDescription>
            {body}
          </SheetContent>
        </Sheet>
      )}

      {isGroup && isAdmin && (
        <AddMembersModal open={showAddMembers} onOpenChange={setShowAddMembers} chat={chat} />
      )}
    </>
  );
}
