"use client";

import { toast } from "sonner";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { useAuthStore } from "@/stores/authStore";
import type { ApiResponse, PrivacyAudience, PrivacySettings } from "@/types";
import { ChoiceRow, SwitchRow } from "./controls";
import { SettingsSection } from "./SettingsSection";
import { TIMER_CHOICES } from "@/lib/timer";

const TIMERS = TIMER_CHOICES.map((c) => ({
  value: String(c.seconds),
  label: c.label,
}));

const AUDIENCES: { value: PrivacyAudience; label: string }[] = [
  { value: "everyone", label: "Everyone" },
  { value: "contacts", label: "Contacts" },
  { value: "nobody", label: "Nobody" },
];

/** Who can see and reach you. Each change is saved as it's made. */
export function PrivacySection() {
  const privacy = useAuthStore((s) => s.user?.privacy);
  const updateUser = useAuthStore((s) => s.updateUser);
  if (!privacy) return null;

  async function change<K extends keyof PrivacySettings>(
    key: K,
    value: PrivacySettings[K],
  ) {
    const now = () => useAuthStore.getState().user?.privacy;
    const before = now();
    if (!before || before[key] === value) return;
    // Shown at once; only this setting is put back if saving fails
    updateUser({ privacy: { ...before, [key]: value } });
    try {
      await api.patch<ApiResponse<{ privacy: PrivacySettings }>>(
        "/users/me/privacy",
        {
          [key]: value,
        },
      );
    } catch (error) {
      const latest = now();
      if (latest?.[key] === value)
        updateUser({ privacy: { ...latest, [key]: before[key] } });
      toast.error(
        apiErrorMessage(error, "Couldn't save that setting. Try again"),
      );
    }
  }

  return (
    <SettingsSection
      id="privacy"
      title="Privacy"
      description="Contacts are people you share a chat with."
    >
      <div className="space-y-5">
        <ChoiceRow
          title="Last seen and online"
          description="With nobody, you won't see other people's either"
          choices={AUDIENCES}
          value={privacy.lastSeen}
          onChange={(v) => void change("lastSeen", v)}
        />
        <ChoiceRow
          title="Who can message you"
          description="People who aren't contacts go to Requests first"
          choices={AUDIENCES}
          value={privacy.messages}
          onChange={(v) => void change("messages", v)}
        />
        <ChoiceRow
          title="Who can add you to groups"
          description="Anyone else sends you an invite"
          choices={AUDIENCES}
          value={privacy.groups}
          onChange={(v) => void change("groups", v)}
        />
        <SwitchRow
          title="Read receipts"
          description="When off, you won't see other people's either"
          checked={privacy.readReceipts}
          onChange={(v) => void change("readReceipts", v)}
        />
        <SwitchRow
          title="Typing indicator"
          description="Show others when you're typing"
          checked={privacy.typing}
          onChange={(v) => void change("typing", v)}
        />
        <ChoiceRow
          title="Disappearing messages"
          description="The timer for chats you start. Each chat can change its own."
          choices={TIMERS}
          value={String(privacy.defaultTimer ?? 0)}
          onChange={(v) => void change("defaultTimer", Number(v))}
        />
        <SwitchRow
          title="Find me by email"
          description="People who know your full email address can find you"
          checked={privacy.findableByEmail}
          onChange={(v) => void change("findableByEmail", v)}
        />
      </div>
    </SettingsSection>
  );
}
