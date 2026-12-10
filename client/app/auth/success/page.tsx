"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Wordmark } from "@/components/brand/Wordmark";

import { refreshSession } from "@/lib/auth";
import { useAuthStore } from "@/stores/authStore";

/*
 * Google OAuth landing page.
 *
 * The API's callback has already created a session and set the httpOnly
 * refresh cookie (tokens never travel in the URL). A silent refresh turns that
 * cookie into an in-memory access token plus the user, then we go to /chats.
 */
export default function AuthSuccessPage() {
  const router = useRouter();
  const didRun = useRef(false);

  useEffect(() => {
    // Strict-mode guard — only run once
    if (didRun.current) return;
    didRun.current = true;

    async function handleSuccess() {
      try {
        await refreshSession();
        const user = useAuthStore.getState().user;
        if (!user) throw new Error("No profile after sign-in");
        router.replace("/chats");
      } catch {
        toast.error("Google sign-in didn't finish. Try again");
        router.replace("/login");
      }
    }

    handleSuccess();
  }, [router]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background">
      <Wordmark />
      <p role="status" className="flex items-center gap-2 text-sm text-subtle">
        <Loader2 aria-hidden="true" className="size-4 animate-spin text-muted-foreground" />
        Signing you in…
      </p>
    </div>
  );
}
