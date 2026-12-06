"use client";

import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { useAuthStore } from "@/stores/authStore";
import { bootstrapSession } from "@/lib/auth";

interface ProtectedRouteProps {
  children: React.ReactNode;
}

/**
 * Client-side auth gate for the (main) app. proxy.ts already sent visitors
 * without a session cookie to /login; this restores the in-memory session
 * with a silent refresh, then renders the app. If the session turns out to
 * be over, it goes to /login with a full page load so no chat data from the
 * old session stays in memory.
 */
export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const status = useAuthStore((s) => s.status);

  useEffect(() => {
    if (status === "idle") bootstrapSession();
    if (status === "unauthenticated") window.location.replace("/login");
  }, [status]);

  if (status !== "authenticated") {
    return (
      <div
        className="h-screen flex items-center justify-center bg-background"
        role="status"
        aria-label="Loading"
      >
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return <>{children}</>;
}
