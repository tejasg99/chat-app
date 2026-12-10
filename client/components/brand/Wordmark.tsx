import { cn } from "@/lib/utils";

/**
 * The product name, set flat in the display face. No tile, no icon: the
 * name is the mark.
 */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "font-heading text-[17px] leading-none font-semibold text-foreground",
        className,
      )}
    >
      Chat2vent
    </span>
  );
}
