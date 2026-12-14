"use client";

import { LiveDots } from "@/components/shared/LiveDots";

interface TypingIndicatorProps {
  names: string[];
}

/** Live, so it may loop: three dots breathing on the shared curve. */
export function TypingIndicator({ names }: TypingIndicatorProps) {
  const label =
    names.length === 0
      ? ""
      : names.length === 1
        ? `${names[0]} is typing`
        : names.length === 2
          ? `${names[0]} and ${names[1]} are typing`
          : "Several people are typing";

  return (
    // Always mounted so screen readers hear the change
    <div role="status" aria-live="polite" className="mx-auto h-6 w-full max-w-3xl px-4">
      {names.length > 0 && (
        <div className="flex h-6 items-center gap-2 text-xs text-muted-foreground">
          <LiveDots />
          {label}
        </div>
      )}
    </div>
  );
}
