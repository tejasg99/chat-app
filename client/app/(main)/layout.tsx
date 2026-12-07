"use client";

import { useRealtime } from "@/hooks/useRealtime";
import { ProtectedRoute } from "@/components/shared/ProtectedRoute";
import { ErrorBoundary } from "@/components/shared/ErrorBoundary";

export default function MainLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Session restore (silent refresh) happens in <ProtectedRoute>; the socket
  // connects once it has succeeded.
  useRealtime();

  return (
    <ProtectedRoute>
      <ErrorBoundary>
        <div className="h-screen flex overflow-hidden bg-background">
          {children}
        </div>
      </ErrorBoundary>
    </ProtectedRoute>
  );
}
