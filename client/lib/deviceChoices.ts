import { THEME_STORAGE_KEY } from "@/hooks/useTheme";
import { DEVICE_STORAGE_KEY } from "@/stores/deviceStore";

/*
 * Signing out makes the browser drop everything this site stored (the server's
 * Clear-Site-Data header). These hold nothing about the account, so they're put back:
 * nobody wants the theme to change because they signed out.
 */
const KEPT = [
  THEME_STORAGE_KEY,
  DEVICE_STORAGE_KEY,
  "chat2vent:ui",
  "chat2vent:notifications-dismissed",
];

/** Runs a request that signs this device out, keeping the device's own settings. */
export async function keepDeviceChoices<T>(request: () => Promise<T>): Promise<T> {
  const saved: [string, string][] = [];
  try {
    for (const key of KEPT) {
      const value = localStorage.getItem(key);
      if (value !== null) saved.push([key, value]);
    }
  } catch {
    // storage blocked: nothing to keep
  }
  try {
    return await request();
  } finally {
    try {
      for (const [key, value] of saved) {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      }
    } catch {
      // storage blocked
    }
  }
}
