"use client";

import { useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "@/hooks/useTheme";
import {
  notificationPermission,
  requestNotificationPermission,
} from "@/lib/notifications";
import { cn } from "@/lib/utils";
import { SettingsSection, primaryButtonClass } from "./SettingsSection";

export function PreferencesSection() {
  const { theme, setTheme, mounted } = useTheme();
  const [permission, setPermission] = useState(notificationPermission);

  return (
    <SettingsSection id="preferences" title="Appearance and notifications">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-foreground">Theme</p>
            <p className="text-sm text-muted-foreground">Saved on this device</p>
          </div>
          <div
            role="radiogroup"
            aria-label="Theme"
            className="flex rounded-lg border border-border bg-raised p-0.5"
          >
            {(
              [
                { value: "light", label: "Light", Icon: Sun },
                { value: "dark", label: "Dark", Icon: Moon },
                { value: "system", label: "System", Icon: Monitor },
              ] as const
            ).map(({ value, label, Icon }) => {
              const checked = mounted && theme === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  onClick={() => setTheme(value)}
                  className={cn(
                    "flex h-8 items-center gap-2 rounded-md px-3 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10",
                    checked
                      ? "bg-card text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.06)]"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="size-4 stroke-[1.5]" />
                  {label}
                </button>
              );
            })}
          </div>
        </div>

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
      </div>
    </SettingsSection>
  );
}
