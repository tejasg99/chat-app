"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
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
    <div className="h-full w-full overflow-y-auto bg-background">
      <div className="mx-auto max-w-2xl space-y-4 px-4 py-6 sm:py-10">
        <div className="flex items-center gap-2 pb-2">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/chats" aria-label="Back to chats">
              <ArrowLeft />
            </Link>
          </Button>
          <h1 className="font-heading text-2xl font-semibold text-foreground">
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
