"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";
import { toast } from "sonner";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ApiResponse, IAdminChatSummary, IAdminMessage } from "@/types";

/** What a moderator asked to see, with the reason they gave (logged by the server) */
export type AdminChatTarget =
  | { kind: "chat"; chatId: string; title: string; reason: string }
  | { kind: "user"; userId: string; name: string; reason: string };

const button = buttonVariants({ variant: "ghost", size: "sm" });

const chatTitle = (c: IAdminChatSummary) =>
  c.type === "group"
    ? c.name
      ? `Group "${c.name}"`
      : `Encrypted group (${c.members.length})`
    : c.members.map((m) => m.name).join(" and ");

function Messages({
  chatId,
  reason,
  onLogged,
}: {
  chatId: string;
  reason: string;
  onLogged: () => void;
}) {
  const [messages, setMessages] = useState<IAdminMessage[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [encrypted, setEncrypted] = useState(false);
  const [state, setState] = useState<"loading" | "idle" | "error">("loading");

  type Page = {
    messages: IAdminMessage[];
    nextCursor: string | null;
    encrypted: boolean;
  };

  const fetchPage = async (before?: string): Promise<Page> => {
    const { data } = await api.post<ApiResponse<Page>>(
      `/admin/chats/${chatId}/messages`,
      {
        reason,
        ...(before && { cursor: before }),
      },
    );
    return data.data!;
  };

  const show = (page: Page, older: boolean) => {
    // Newest first from the server; shown oldest at the top
    setMessages((m) => [...[...page.messages].reverse(), ...(older ? m : [])]);
    setCursor(page.nextCursor);
    setEncrypted(page.encrypted);
    setState("idle");
    onLogged();
  };

  const fail = (err: unknown) => {
    setState("error");
    toast.error(apiErrorMessage(err, "Couldn't open the chat. Try again"));
  };

  const loadOlder = (before: string) => {
    setState("loading");
    fetchPage(before).then((page) => show(page, true), fail);
  };

  useEffect(() => {
    let live = true;
    fetchPage().then(
      (page) => live && show(page, false),
      (err) => live && fail(err),
    );
    return () => {
      live = false;
    };
    // Once per chat: each load is a logged look
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  return (
    <div className="space-y-2">
      {encrypted && (
        <p className="rounded-md bg-raised px-3 py-2 text-xs text-muted-foreground">
          End-to-end encrypted. Messages sent since then can&apos;t be read
          here; ask for a report to see one.
        </p>
      )}
      {cursor && (
        <button
          type="button"
          className={button}
          disabled={state === "loading"}
          onClick={() => loadOlder(cursor)}
        >
          Load older messages
        </button>
      )}
      {state === "error" && messages.length === 0 ? (
        <p className="text-sm text-destructive">
          Couldn&apos;t load the messages.
        </p>
      ) : state === "loading" && messages.length === 0 ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : messages.length === 0 ? (
        <p className="text-sm text-muted-foreground">No messages.</p>
      ) : (
        <ol aria-label="Messages" className="space-y-1.5">
          {messages.map((m) => (
            <li key={m._id} className="text-sm">
              <span className="font-medium text-foreground">
                {m.sender.name || "Deleted account"}
              </span>{" "}
              <span className="text-xs text-muted-foreground">
                {format(new Date(m.createdAt), "d MMM yyyy, HH:mm")}
                {m.editedAt && " · edited"}
                {m.hiddenFor > 0 && " · deleted by someone for themselves"}
              </span>
              <div className="whitespace-pre-wrap break-words text-foreground">
                {m.isDeleted ? (
                  <span className="text-muted-foreground">
                    {m.removedByAdmin ? "Removed by an admin" : "Deleted"}
                  </span>
                ) : m.type === "encrypted" ? (
                  <span className="text-muted-foreground">Encrypted</span>
                ) : m.type === "image" ? (
                  <span className="text-muted-foreground">Photo</span>
                ) : m.type === "system" ? (
                  <span className="text-muted-foreground">{m.content}</span>
                ) : (
                  m.content
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function UserChats({
  userId,
  reason,
  onOpen,
  onLogged,
}: {
  userId: string;
  reason: string;
  onOpen: (chat: IAdminChatSummary) => void;
  onLogged: () => void;
}) {
  const [chats, setChats] = useState<IAdminChatSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .post<ApiResponse<{ chats: IAdminChatSummary[] }>>(
        `/admin/users/${userId}/chats`,
        {
          reason,
        },
      )
      .then(({ data }) => {
        if (!live) return;
        setChats(data.data!.chats);
        onLogged();
      })
      .catch((err) => {
        if (!live) return;
        setFailed(true);
        toast.error(
          apiErrorMessage(err, "Couldn't load their chats. Try again"),
        );
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (failed)
    return (
      <p className="text-sm text-destructive">
        Couldn&apos;t load their chats.
      </p>
    );
  if (!chats) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (chats.length === 0)
    return <p className="text-sm text-muted-foreground">No chats.</p>;
  return (
    <ul className="divide-y divide-border rounded-md border border-border">
      {chats.map((c) => (
        <li
          key={c._id}
          className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
        >
          <span className="min-w-0 truncate text-foreground">
            {chatTitle(c)}
            <span className="ml-2 text-xs text-muted-foreground">
              {c.encrypted ? "encrypted" : "readable"}
              {!c.isActive && " · closed"}
            </span>
          </span>
          <button type="button" className={button} onClick={() => onOpen(c)}>
            Read
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Reads a chat, or lists someone's chats, for moderation. Every load is in the log. */
export function AdminChatViewer({
  target,
  onClose,
  onLogged,
}: {
  target: AdminChatTarget | null;
  onClose: () => void;
  onLogged: () => void;
}) {
  const [opened, setOpened] = useState<IAdminChatSummary | null>(null);
  const close = () => {
    setOpened(null);
    onClose();
  };

  const title =
    target?.kind === "chat"
      ? target.title
      : opened
        ? chatTitle(opened)
        : target
          ? `${target.name}'s chats`
          : "";

  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            For moderation only. Each look is in the moderation log with your
            reason.
          </DialogDescription>
        </DialogHeader>
        {target?.kind === "chat" ? (
          <Messages
            chatId={target.chatId}
            reason={target.reason}
            onLogged={onLogged}
          />
        ) : target && opened ? (
          <>
            <button
              type="button"
              className={button}
              onClick={() => setOpened(null)}
            >
              Back to their chats
            </button>
            <Messages
              chatId={opened._id}
              reason={target.reason}
              onLogged={onLogged}
            />
          </>
        ) : target ? (
          <UserChats
            userId={target.userId}
            reason={target.reason}
            onOpen={setOpened}
            onLogged={onLogged}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
