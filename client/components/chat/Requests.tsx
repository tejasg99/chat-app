"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, ChevronRight, Inbox } from "lucide-react";

import api from "@/lib/axios";
import { chatCache, removeInvite } from "@/lib/chatCache";
import { apiErrorMessage } from "@/lib/errors";
import { useGroupFace } from "@/lib/groups";
import type { ApiResponse, IChat, IGroupInvite } from "@/types";
import { UserAvatar } from "@/components/user/UserAvatar";
import { Button } from "@/components/ui/button";
import { ChatListItem } from "./ChatListItem";

/** The way into Requests, above the chats. Only there when something is waiting. */
export function RequestsRow({ count, onOpen }: { count: number; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="mb-0.5 flex h-12 w-full items-center gap-3 rounded-lg px-2 text-left text-sm text-foreground transition-colors outline-none hover:bg-raised/60 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex w-10 justify-center">
        <Inbox aria-hidden="true" className="size-4 stroke-[1.5] text-muted-foreground" />
      </span>
      <span className="flex-1 font-medium">Requests</span>
      <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
      <ChevronRight aria-hidden="true" className="size-4 stroke-[1.5] text-muted-foreground" />
    </button>
  );
}

function InviteItem({ invite }: { invite: IGroupInvite }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<"join" | "decline" | null>(null);
  const { name, avatar } = useGroupFace(invite.chatId, invite);

  async function answer(join: boolean) {
    const cache = chatCache(queryClient);
    setBusy(join ? "join" : "decline");
    try {
      if (join) {
        const { data } = await api.post<ApiResponse<IChat>>(
          `/chats/${invite.chatId}/invite/accept`,
        );
        if (data.data) cache.upsertChat(data.data);
        router.push(`/chats/${invite.chatId}`);
      } else {
        await api.delete(`/chats/${invite.chatId}/invite`);
      }
      cache.setInvites((list) => removeInvite(list, invite.chatId));
    } catch (error) {
      toast.error(
        apiErrorMessage(
          error,
          join ? "Couldn't join the group. Try again" : "Couldn't decline. Try again",
        ),
      );
      setBusy(null);
    }
  }

  return (
    <div className="rounded-lg px-2 py-3">
      <div className="flex items-center gap-3">
        <UserAvatar name={name} avatar={avatar} size="md" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{name}</p>
          <p className="truncate text-sm text-muted-foreground">
            {invite.invitedBy.name} invited you
          </p>
          <p className="text-xs text-muted-foreground">
            {invite.memberCount} {invite.memberCount === 1 ? "member" : "members"}
          </p>
        </div>
      </div>
      <div className="mt-2 flex gap-2 pl-13">
        <Button
          size="sm"
          onClick={() => void answer(true)}
          disabled={busy !== null}
          aria-label={`Join ${name}`}
        >
          {busy === "join" ? "Joining…" : "Join"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void answer(false)}
          disabled={busy !== null}
          aria-label={`Decline ${name}`}
        >
          Decline
        </Button>
      </div>
    </div>
  );
}

/** Group invites and messages from strangers, in place of the chat list. */
export function RequestsList({
  chats,
  invites,
  onBack,
}: {
  chats: IChat[];
  invites: IGroupInvite[];
  onBack: () => void;
}) {
  return (
    <section aria-label="Requests">
      <div className="mb-1 flex items-center gap-1">
        <Button variant="ghost" size="icon" onClick={onBack} aria-label="Back to all chats">
          <ArrowLeft />
        </Button>
        <h2 className="text-sm font-medium text-foreground">Requests</h2>
      </div>
      {chats.length + invites.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">No requests</p>
      ) : (
        <>
          <p className="px-2 pb-2 text-sm text-muted-foreground">
            From people you don&apos;t share a chat with. They aren&apos;t told if you ignore them.
          </p>
          <ul className="flex flex-col gap-0.5">
            {invites.map((invite) => (
              <li key={invite.chatId}>
                <InviteItem invite={invite} />
              </li>
            ))}
            {chats.map((chat) => (
              <li key={chat._id}>
                <ChatListItem chat={chat} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
