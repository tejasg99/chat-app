"use client";

import { useEffect } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import api from "@/lib/axios";
import type { ApiResponse, IUser } from "@/types";
import { ProfileSection } from "@/components/settings/ProfileSection";
import { PreferencesSection } from "@/components/settings/PreferencesSection";
import { PrivacySection } from "@/components/settings/PrivacySection";
import { BlockedUsersSection } from "@/components/settings/BlockedUsersSection";
import { SecuritySection } from "@/components/settings/SecuritySection";
import { DeleteAccountSection } from "@/components/settings/DeleteAccountSection";
import { TwoFactorSection } from "@/components/settings/TwoFactorSection";
import { EncryptionSection } from "@/components/settings/EncryptionSection";
import { YourDataSection } from "@/components/settings/YourDataSection";

export default function SettingsPage() {
  // Only GET /users/me says whether the account has a password
  const { data: me } = useQuery({
    queryKey: ["users", "me"],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<IUser>>("/users/me");
      return data.data;
    },
  });

  // Back from confirming with Google (GET /auth/google?intent=reauth)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("reauth");
    if (!result) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (result === "done")
      toast.success("Confirmed. You have 10 minutes to make the change");
    else toast.error("That Google account isn't the one you're signed in with");
  }, []);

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
        <PrivacySection />
        <EncryptionSection hasPassword={me?.hasPassword} />
        <BlockedUsersSection />
        <SecuritySection hasPassword={me?.hasPassword} />
        <TwoFactorSection me={me ?? undefined} />
        <YourDataSection />
        <DeleteAccountSection hasPassword={me?.hasPassword} />
      </div>
    </div>
  );
}
