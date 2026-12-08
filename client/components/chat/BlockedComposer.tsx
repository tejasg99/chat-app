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
  | { kind: "gone" };

/** Shown in place of the composer when sending isn't allowed. */
export function BlockedComposer({ state }: { state: BlockState }) {
  const [busy, setBusy] = useState(false);

  async function unblock(userId: string) {
    setBusy(true);
    try {
      const { data } = await api.delete<
        ApiResponse<{ blockedUsers: string[] }>
      >(`/users/block/${userId}`);
      if (data.data)
        useAuthStore
          .getState()
          .updateUser({ blockedUsers: data.data.blockedUsers });
    } catch {
      toast.error("Couldn't unblock. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shrink-0 px-4 pb-4 pt-2">
      <div
        role="status"
        className="flex items-center justify-center gap-2 rounded-2xl bg-surface-container px-4 py-3 text-sm text-muted-foreground"
      >
        {state.kind === "byMe" ? (
          <>
            <span>You blocked {state.name}</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void unblock(state.userId)}
              className="font-medium text-brand-primary hover:underline underline-offset-2 disabled:opacity-50"
            >
              {busy ? "Unblocking…" : "Unblock"}
            </button>
          </>
        ) : state.kind === "byThem" ? (
          <span>You can&apos;t reply to this conversation</span>
        ) : (
          <span>This account no longer exists</span>
        )}
      </div>
    </div>
  );
}
