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
    <div className="mx-4 mb-3 flex items-center gap-3 rounded-xl bg-surface-container px-3 py-2.5">
      <Bell className="w-4 h-4 shrink-0 text-muted-foreground" />
      <p className="flex-1 text-xs text-foreground">
        Get notified about new messages
      </p>
      <button
        type="button"
        onClick={enable}
        className="text-xs font-semibold text-brand-primary hover:underline underline-offset-2"
      >
        Turn on
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        className="text-muted-foreground hover:text-foreground"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
