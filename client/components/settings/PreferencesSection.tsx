"use client";

import { useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "@/hooks/useTheme";
import {
  notificationPermission,
  requestNotificationPermission,
} from "@/lib/notifications";
import { cn } from "@/lib/utils";
import { useDeviceStore } from "@/stores/deviceStore";
import { ChoiceRow, SwitchRow } from "./controls";
import { SettingsSection, primaryButtonClass } from "./SettingsSection";

const THEMES = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
] as const;

export function PreferencesSection() {
  const { theme, setTheme, mounted } = useTheme();
  const hideText = useDeviceStore((s) => s.hideNotificationText);
  const setHideText = useDeviceStore((s) => s.setHideNotificationText);
  const [permission, setPermission] = useState(notificationPermission);

  return (
    <SettingsSection id="preferences" title="Appearance and notifications">
      <div className="space-y-5">
        <ChoiceRow
          title="Theme"
          description="Saved on this device"
          choices={THEMES}
          value={mounted ? theme : undefined}
          onChange={setTheme}
        />

        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-foreground">
              Message notifications
            </p>
            <p className="text-sm text-muted-foreground">
              {permission === "granted"
                ? "On for chats you aren't looking at"
                : permission === "denied"
                  ? "Blocked by your browser. Allow notifications for this site in its settings"
                  : permission === "unsupported"
                    ? "This browser doesn't support notifications"
                    : "For new messages in chats you aren't looking at"}
            </p>
          </div>
          {permission === "default" && (
            <button
              type="button"
              onClick={async () =>
                setPermission(await requestNotificationPermission())
              }
              className={cn(primaryButtonClass, "shrink-0")}
            >
              Turn on
            </button>
          )}
        </div>

        <SwitchRow
          title="Hide message text in notifications"
          description="Show who wrote, but not what. Saved on this device"
          checked={mounted && hideText}
          onChange={setHideText}
        />
      </div>
    </SettingsSection>
  );
}
