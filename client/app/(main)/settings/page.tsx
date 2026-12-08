"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import api from "@/lib/axios";
import type { ApiResponse, IUser } from "@/types";
import { ProfileSection } from "@/components/settings/ProfileSection";
import { PreferencesSection } from "@/components/settings/PreferencesSection";
import { BlockedUsersSection } from "@/components/settings/BlockedUsersSection";
import { SecuritySection } from "@/components/settings/SecuritySection";
import { DeleteAccountSection } from "@/components/settings/DeleteAccountSection";

export default function SettingsPage() {
  // Only GET /users/me says whether the account has a password
  const { data: me } = useQuery({
    queryKey: ["users", "me"],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<IUser>>("/users/me");
      return data.data;
    },
  });

  return (
    <div className="h-full w-full overflow-y-auto bg-surface-container-low">
      <div className="mx-auto max-w-2xl px-4 py-6 sm:py-10 space-y-4">
        <div className="flex items-center gap-2 pb-2">
          <Link
            href="/chats"
            className="w-9 h-9 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-container"
            aria-label="Back to chats"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <h1 className="font-heading text-xl font-semibold text-foreground">
            Settings
          </h1>
        </div>

        <ProfileSection />
        <PreferencesSection />
        <BlockedUsersSection />
        <SecuritySection hasPassword={me?.hasPassword} />
        <DeleteAccountSection hasPassword={me?.hasPassword} />
      </div>
    </div>
  );
}
