"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, MessageCircle } from "lucide-react";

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
        if (!user) throw new Error("Failed to fetch user profile.");
        toast.success(`Welcome, ${user.name}!`);
        router.replace("/chats");
      } catch {
        toast.error("Google sign-in failed. Please try again.");
        router.replace("/login");
      }
    }

    handleSuccess();
  }, [router]);

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background gap-4">
      {/* Brand mark */}
      <div className="w-12 h-12 rounded-xl bg-brand-primary flex items-center justify-center mb-2">
        <MessageCircle className="w-6 h-6 text-on-primary" />
      </div>

      {/* Loading state */}
      <div className="flex items-center gap-3 text-muted-foreground">
        <Loader2 className="w-5 h-5 animate-spin text-brand-primary" />
        <span className="text-sm font-medium">Completing sign-in…</span>
      </div>
    </div>
  );
}
