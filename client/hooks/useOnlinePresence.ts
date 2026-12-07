"use client";

import { usePresenceStore } from "@/stores/presenceStore";
import { IPublicUser } from "@/types";

/**
 * Live online status from socket presence. The server sends a snapshot of
 * your contacts on every connect and updates after that, so a stale
 * `user.isOnline` from an earlier fetch is never trusted.
 */
export function useOnlinePresence(user?: IPublicUser | null): boolean {
  return usePresenceStore((s) => (user ? s.onlineUsers.has(user._id) : false));
}

/** Most recent "last seen" we know of: from a live offline event, else the fetched user. */
export function useLastSeen(user?: IPublicUser | null): string | undefined {
  const live = usePresenceStore((s) => (user ? s.lastSeen[user._id] : undefined));
  return live ?? user?.lastSeen;
}
