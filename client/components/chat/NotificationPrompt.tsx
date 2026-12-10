"use client";

import { useState, useSyncExternalStore } from "react";
import { Bell, X } from "lucide-react";

import {
  notificationPermission,
  requestNotificationPermission,
} from "@/lib/notifications";

const DISMISSED_KEY = "chat2vent:notifications-dismissed";

const subscribeNoop = () => () => {};

/**
 * Offers browser notifications for new messages. Browsers only allow the
 * permission prompt from a click, so this asks rather than prompting on load.
 * Hidden once answered or dismissed.
 */
export function NotificationPrompt() {
  // Read browser-only state without a hydration mismatch
  const initial = useSyncExternalStore(
    subscribeNoop,
    () =>
      notificationPermission() === "default" &&
      localStorage.getItem(DISMISSED_KEY) !== "1",
    () => false,
  );
  const [hidden, setHidden] = useState(false);

  if (!initial || hidden) return null;

  async function enable() {
    await requestNotificationPermission();
    setHidden(true);
  }

  function dismiss() {
    localStorage.setItem(DISMISSED_KEY, "1");
    setHidden(true);
  }

  return (
    <div className="mx-4 mb-3 flex items-center gap-2 rounded-lg border border-border px-3 py-2">
      <Bell aria-hidden="true" className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
      <p className="flex-1 text-sm text-subtle">Notify me of new messages</p>
      <button
        type="button"
        onClick={enable}
        className="rounded-sm text-sm font-medium text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        Turn on
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        className="-mr-1 flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-raised hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11"
      >
        <X className="size-4 stroke-[1.5]" />
      </button>
    </div>
  );
}
