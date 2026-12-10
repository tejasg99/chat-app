import { Skeleton } from "@/components/ui/skeleton";
import { MessageListSkeleton } from "./MessageListSkeleton";

export function ChatWindowSkeleton() {
  return (
    <div className="flex h-full flex-col overflow-hidden bg-background" aria-hidden="true">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-sidebar px-4">
        <Skeleton className="size-8 shrink-0 rounded-full" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-3.5 w-36" />
          <Skeleton className="h-3 w-20" />
        </div>
      </div>
      <div className="flex-1 overflow-hidden">
        <MessageListSkeleton count={9} />
      </div>
      <div className="shrink-0 px-4 pt-2 pb-4">
        <Skeleton className="h-12 w-full rounded-2xl" />
      </div>
    </div>
  );
}
