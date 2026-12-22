"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import api from "@/lib/axios";
import { chatCache, chatKeys } from "@/lib/chatCache";
import { apiErrorMessage } from "@/lib/errors";
import { refetchLatest } from "@/lib/liveQuery";
import { useAuthStore } from "@/stores/authStore";
import type { ApiResponse, IChat, IPublicUser } from "@/types";
import { Button } from "@/components/ui/button";

type Answer = "accept" | "delete" | "block";

const FAILED: Record<Answer, string> = {
  accept: "Couldn't accept the request. Try again",
  delete: "Couldn't delete the request. Try again",
  block: "Couldn't block them. Try again",
};

/** In place of the composer while a stranger's message request waits for your answer. */
export function RequestBar({ chat, from }: { chat: IChat; from: IPublicUser }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<Answer | null>(null);

  async function answer(choice: Answer) {
    if (
      choice === "block" &&
      !window.confirm(`Block ${from.name}? They won't be able to message you.`)
    ) {
      return;
    }
    const cache = chatCache(queryClient);
    setBusy(choice);
    try {
      if (choice === "accept") {
        const { data } = await api.post<ApiResponse<IChat>>(`/chats/${chat._id}/accept`);
        if (data.data) cache.upsertChat(data.data);
        // Photos come with addresses now
        refetchLatest(queryClient, chatKeys.messages(chat._id));
        return;
      }
      if (choice === "block") {
        const { data } = await api.post<ApiResponse<{ blockedUsers: string[] }>>(
          `/users/block/${from._id}`,
        );
        if (data.data)
          useAuthStore.getState().updateUser({ blockedUsers: data.data.blockedUsers });
      } else {
        await api.delete(`/chats/${chat._id}/request`);
      }
      router.push("/chats");
      cache.removeChat(chat._id);
    } catch (error) {
      toast.error(apiErrorMessage(error, FAILED[choice]));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="shrink-0 px-4 pt-1 pb-4">
      <section
        aria-label="Message request"
        className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4"
      >
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-sm font-medium text-foreground">
            {from.name} wants to message you
          </p>
          <p className="text-sm text-muted-foreground">
            They can&apos;t see that you&apos;ve read this unless you accept
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="destructive-ghost"
            onClick={() => void answer("block")}
            disabled={busy !== null}
          >
            Block
          </Button>
          <Button variant="ghost" onClick={() => void answer("delete")} disabled={busy !== null}>
            Delete
          </Button>
          <Button onClick={() => void answer("accept")} disabled={busy !== null}>
            {busy === "accept" ? "Accepting…" : "Accept"}
          </Button>
        </div>
      </section>
    </div>
  );
}
