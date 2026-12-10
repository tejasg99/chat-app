import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface MessageListSkeletonProps {
  count?: number;
}

// Fixed widths and sides so the placeholder looks like a conversation
const BUBBLE_WIDTHS = ["w-48", "w-64", "w-56", "w-40", "w-72", "w-52", "w-36", "w-60", "w-44"];
const OWN = [false, false, true, false, true, true, false, false, true];

export function MessageListSkeleton({ count = 8 }: MessageListSkeletonProps) {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3 px-4 py-6" aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => {
        const isOwn = OWN[i % OWN.length];
        return (
          <div key={i} className={cn("flex", isOwn ? "justify-end" : "justify-start pl-10")}>
            <Skeleton className={cn("h-10 rounded-bubble", BUBBLE_WIDTHS[i % BUBBLE_WIDTHS.length])} />
          </div>
        );
      })}
    </div>
  );
}
