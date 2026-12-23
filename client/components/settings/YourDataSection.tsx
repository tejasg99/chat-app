"use client";

import { useState } from "react";
import Link from "next/link";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import api from "@/lib/axios";
import { decryptExport } from "@/lib/encryption";
import { knownGroupNames } from "@/lib/groups";
import { apiErrorMessage } from "@/lib/errors";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "./SettingsSection";

/** Export what the account holds, and where to read how long things are kept (S37). */
export function YourDataSection() {
  const [busy, setBusy] = useState(false);

  async function download() {
    setBusy(true);
    try {
      const { data: exported } = await api.get<{ messages?: []; chats?: [] }>("/users/me/export");
      // Encrypted messages come as ciphertext: only this device can put the text back
      const data = await decryptExport(
        exported,
        useAuthStore.getState().user?._id ?? "",
        knownGroupNames(),
      );
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `chat2vent-data-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(
        apiErrorMessage(error, "Couldn't export your data. Try again"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSection
      id="data"
      title="Your data"
      description="A file with your profile, sessions, chats, the messages you sent and your reports. Photos are links that work for 30 minutes, so save the ones you want soon after."
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void download()}
          disabled={busy}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Download />}
          Export my data
        </Button>
        <Link
          href="/privacy"
          className="rounded-sm text-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          What we keep, and for how long
        </Link>
      </div>
    </SettingsSection>
  );
}
