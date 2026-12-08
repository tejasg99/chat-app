"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useAuthStore } from "@/stores/authStore";
import { ReportsAdmin } from "@/components/admin/ReportsAdmin";

export default function AdminReportsPage() {
  const role = useAuthStore((s) => s.user?.role);

  return (
    <div className="h-full w-full overflow-y-auto bg-surface-container-low">
      <div className="mx-auto max-w-3xl px-4 py-6 sm:py-10">
        <div className="flex items-center gap-2 pb-4">
          <Link
            href="/chats"
            className="w-9 h-9 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-container"
            aria-label="Back to chats"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <h1 className="font-heading text-xl font-semibold text-foreground">
            Reports
          </h1>
        </div>
        {role === "admin" ? (
          <ReportsAdmin />
        ) : (
          <p className="text-sm text-muted-foreground">
            This page is for moderators.
          </p>
        )}
      </div>
    </div>
  );
}
