import { cn } from "@/lib/utils";

/**
 * Three dots breathing on the shared curve. Only for things that are live
 * right now (someone typing, a search waiting on other people), since only
 * live things loop. Decorative: pair it with text that says what's happening.
 */
export function LiveDots({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-1", className)} aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="block size-1.5 animate-typing rounded-full bg-current"
          style={{ animationDelay: `${i * 160}ms` }}
        />
      ))}
    </span>
  );
}
