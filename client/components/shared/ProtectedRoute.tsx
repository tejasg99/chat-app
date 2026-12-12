"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useAuthStore } from "@/stores/authStore";
import { bootstrapSession } from "@/lib/auth";

/** After this long without a session, say we're still trying to reach the server */
const SLOW_RESTORE_MS = 8_000;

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
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (status === "idle") bootstrapSession();
    if (status === "unauthenticated") window.location.replace("/login");
  }, [status]);

  useEffect(() => {
    if (status === "authenticated") return;
    const timer = setTimeout(() => setSlow(true), SLOW_RESTORE_MS);
    return () => clearTimeout(timer);
  }, [status]);

  if (status !== "authenticated") {
    return (
      <div
        className="h-screen flex items-center justify-center bg-background"
        role="status"
        aria-label="Loading"
      >
        <div className="flex flex-col items-center gap-3 px-6 text-center">
          <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
          {slow && (
            <p className="text-sm text-muted-foreground">
              Can&apos;t reach the server yet. Still trying&hellip;
            </p>
          )}
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
