"use client";

import { useState } from "react";
import { toast } from "sonner";
import api from "@/lib/axios";
import { useAuthStore } from "@/stores/authStore";
import type { ApiResponse } from "@/types";

/** Why a direct chat can't be written in */
export type BlockState =
  | { kind: "byMe"; userId: string; name: string }
  | { kind: "byThem" }
  /** You've sent as many messages as a request may have */
  | { kind: "waiting"; name: string }
  | { kind: "gone" };

/** Shown in place of the composer when sending isn't allowed. */
export function BlockedComposer({ state }: { state: BlockState }) {
  const [busy, setBusy] = useState(false);

  async function unblock(userId: string) {
    setBusy(true);
    try {
      const { data } = await api.delete<ApiResponse<{ blockedUsers: string[] }>>(
        `/users/block/${userId}`,
      );
      if (data.data)
        useAuthStore.getState().updateUser({ blockedUsers: data.data.blockedUsers });
    } catch {
      toast.error("Couldn't unblock. Try again");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shrink-0 px-4 pt-1 pb-4">
      <div
        role="status"
        className="mx-auto flex min-h-12 max-w-3xl items-center justify-center gap-2 rounded-2xl border border-border bg-card px-4 text-sm text-subtle"
      >
        {state.kind === "byMe" ? (
          <>
            <span>You blocked {state.name}</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void unblock(state.userId)}
              className="rounded-sm font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              {busy ? "Unblocking…" : "Unblock"}
            </button>
          </>
        ) : state.kind === "byThem" ? (
          <span>You can&apos;t reply to this conversation</span>
        ) : state.kind === "waiting" ? (
          <span>You can send more once {state.name} accepts your request</span>
        ) : (
          <span>This account no longer exists</span>
        )}
      </div>
    </div>
  );
}
