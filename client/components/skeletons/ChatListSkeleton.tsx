import { Skeleton } from "@/components/ui/skeleton";

interface ChatListSkeletonProps {
  count?: number;
}

export function ChatListSkeleton({ count = 7 }: ChatListSkeletonProps) {
  return (
    <div className="flex flex-col gap-0.5" aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex h-16 items-center gap-3 px-2">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <div className="flex items-center justify-between gap-4">
              <Skeleton className="h-3.5" style={{ width: `${44 + (i % 3) * 16}%` }} />
              <Skeleton className="h-3 w-6 shrink-0" />
            </div>
            <Skeleton className="h-3" style={{ width: `${56 + (i % 4) * 10}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
