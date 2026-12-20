"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/stores/authStore";
import { ReportsAdmin } from "@/components/admin/ReportsAdmin";
import { ModerationLog } from "@/components/admin/ModerationLog";

export default function AdminReportsPage() {
  const role = useAuthStore((s) => s.user?.role);

  return (
    <div className="h-full w-full overflow-y-auto bg-background">
      <div className="mx-auto max-w-3xl px-4 py-6 sm:py-10">
        <div className="flex items-center gap-2 pb-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/chats" aria-label="Back to chats">
              <ArrowLeft />
            </Link>
          </Button>
          <h1 className="font-heading text-2xl font-semibold text-foreground">
            Reports
          </h1>
        </div>
        {role === "admin" ? (
          <>
            <ReportsAdmin />
            <section aria-labelledby="log-title" className="mt-10">
              <h2 id="log-title" className="mb-3 text-base font-semibold text-foreground">
                Moderation log
              </h2>
              <ModerationLog />
            </section>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            This page is for moderators.
          </p>
        )}
      </div>
    </div>
  );
}
