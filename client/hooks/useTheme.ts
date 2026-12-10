"use client";

import { useTheme as useNextTheme } from "next-themes";
import { useSyncExternalStore } from "react";

export type ThemeChoice = "light" | "dark" | "system";

/** localStorage key, kept from the old hook so saved choices carry over */
export const THEME_STORAGE_KEY = "Chat2vent-theme";

const subscribe = () => () => {};

/**
 * Theme state from next-themes. The provider writes the class before paint,
 * so there's no flash. `mounted` is false during SSR and hydration, when the
 * resolved theme isn't known yet: render neutral UI until it's true.
 */
export function useTheme() {
  const { theme, setTheme, resolvedTheme } = useNextTheme();
  const mounted = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const isDark = mounted && resolvedTheme === "dark";

  return {
    mounted,
    theme: (theme ?? "system") as ThemeChoice,
    setTheme: (next: ThemeChoice) => setTheme(next),
    isDark,
    toggleTheme: () => setTheme(isDark ? "light" : "dark"),
  };
}
