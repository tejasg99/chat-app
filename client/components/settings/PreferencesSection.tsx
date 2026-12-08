"use client";

import { useState } from "react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/hooks/useTheme";
import {
  notificationPermission,
  requestNotificationPermission,
} from "@/lib/notifications";
import { cn } from "@/lib/utils";
import { SettingsSection, primaryButtonClass } from "./SettingsSection";

export function PreferencesSection() {
  const { isDark, toggleTheme } = useTheme();
  const [permission, setPermission] = useState(notificationPermission);

  return (
    <SettingsSection id="preferences" title="Appearance and notifications">
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-foreground">Theme</p>
            <p className="text-sm text-muted-foreground">
              Saved on this device.
            </p>
          </div>
          <div
            role="radiogroup"
            aria-label="Theme"
            className="flex rounded-lg bg-surface-container p-1"
          >
            {[
              { dark: false, label: "Light", Icon: Sun },
              { dark: true, label: "Dark", Icon: Moon },
            ].map(({ dark, label, Icon }) => (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={isDark === dark}
                onClick={() => isDark !== dark && toggleTheme()}
                className={cn(
                  "flex items-center gap-1.5 h-8 rounded-md px-3 text-sm",
                  isDark === dark
                    ? "bg-surface-container-lowest text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-foreground">
              Message notifications
            </p>
            <p className="text-sm text-muted-foreground">
              {permission === "granted"
                ? "On. You're notified about messages in chats you aren't looking at."
                : permission === "denied"
                  ? "Blocked in your browser. Allow notifications for this site in the browser's settings."
                  : permission === "unsupported"
                    ? "This browser doesn't support notifications."
                    : "Get notified about messages in chats you aren't looking at."}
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
      </div>
    </SettingsSection>
  );
}
