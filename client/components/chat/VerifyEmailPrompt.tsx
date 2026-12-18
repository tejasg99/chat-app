"use client";

import { useEffect, useState } from "react";
import { MailWarning } from "lucide-react";
import { toast } from "sonner";

import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { useAuthStore } from "@/stores/authStore";
import type { ApiResponse, IUser } from "@/types";

/**
 * Shown until the signed-in user verifies their email. Until then the server
 * refuses new chats, search and random match, so this says why and offers a
 * fresh link. The link is usually opened in another tab or on a phone, so the
 * status is checked again whenever this window comes back into focus.
 */
export function VerifyEmailPrompt() {
  const user = useAuthStore((s) => s.user);
  const [sending, setSending] = useState(false);
  const unverified = user?.emailVerified === false;

  useEffect(() => {
    if (!unverified) return;
    const recheck = () => {
      if (document.visibilityState !== "visible") return;
      api
        .get<ApiResponse<IUser>>("/users/me")
        .then(({ data }) => {
          if (data.data?.emailVerified) useAuthStore.getState().updateUser({ emailVerified: true });
        })
        .catch(() => {});
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [unverified]);

  if (!unverified) return null;

  async function resend() {
    setSending(true);
    try {
      const { data } = await api.post<ApiResponse<{ emailVerified: boolean }>>(
        "/auth/verify-email/resend",
      );
      if (data.data?.emailVerified) {
        useAuthStore.getState().updateUser({ emailVerified: true });
      } else {
        toast.success(`Sent. Check ${user!.email}`);
      }
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, "Couldn't send the link. Try again"));
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      role="status"
      className="mx-4 mb-3 flex items-start gap-2 rounded-lg border border-border px-3 py-2"
    >
      <MailWarning
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 stroke-[1.5] text-muted-foreground"
      />
      <div className="flex-1 text-sm">
        <p className="text-subtle">
          Verify your email to start chats and find people. We sent a link to{" "}
          <span className="font-medium break-all text-foreground">{user.email}</span>.
        </p>
        <button
          type="button"
          onClick={resend}
          disabled={sending}
          className="mt-1 rounded-sm font-medium text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          {sending ? "Sending…" : "Resend link"}
        </button>
      </div>
    </div>
  );
}
