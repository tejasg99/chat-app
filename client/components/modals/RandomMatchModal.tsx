"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Shuffle } from "lucide-react";

import { useAuthStore } from "@/stores/authStore";
import { useRandomMatch } from "@/hooks/useRandomMatch";
import { UserAvatar } from "@/components/user/UserAvatar";
import { LiveDots } from "@/components/shared/LiveDots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** After this long with no one else looking, say so */
const QUIET_AFTER_MS = 20_000;

interface RandomMatchModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Pairs you with someone else who is online and asking at the same moment,
 * then opens the new direct chat. Closing the dialog stops the search.
 */
export function RandomMatchModal({ open, onOpenChange }: RandomMatchModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {/* Mounted only while open, so closing unmounts the search and cancels it */}
        {open && <MatchBody onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function MatchBody({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const { state, find, cancel } = useRandomMatch((chat) => {
    onDone();
    router.push(`/chats/${chat._id}`);
  });

  const searching = state.status === "searching";
  const quiet = useElapsed(searching ? state.since : null, QUIET_AFTER_MS);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Meet someone new</DialogTitle>
        <DialogDescription>
          We&apos;ll pair you with someone who&apos;s online and looking right now, in a new
          direct chat.
        </DialogDescription>
      </DialogHeader>

      {/* You, and the seat across the table */}
      <div className="flex items-center justify-center gap-3 py-2" aria-hidden="true">
        {user && <UserAvatar name={user.name} avatar={user.avatar} size="lg" />}
        <span className="h-px w-8 bg-border" />
        <span className="flex size-16 items-center justify-center rounded-full border border-dashed border-input text-muted-foreground">
          {searching ? <LiveDots /> : <Shuffle className="size-5 stroke-[1.5]" />}
        </span>
      </div>

      <div role="status" aria-live="polite" className="min-h-10 text-center text-sm">
        {searching && (
          <>
            <p className="text-foreground">Looking for someone</p>
            <p className="text-xs text-muted-foreground">
              {quiet
                ? "No one else is looking right now. Keep this open and you'll be matched when someone is"
                : "Keep this open while we look"}
            </p>
          </>
        )}
        {state.status === "error" && <p className="text-destructive">{state.message}</p>}
        {state.status === "idle" && (
          <p className="text-xs text-muted-foreground">
            Never with people you&apos;ve blocked or already chat with
          </p>
        )}
      </div>

      <DialogFooter>
        {searching ? (
          <Button variant="secondary" onClick={cancel}>
            Stop looking
          </Button>
        ) : (
          <Button onClick={() => void find()}>
            <Shuffle />
            {state.status === "error" ? "Try again" : "Find someone"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/** True once `ms` has passed since `since` (false while `since` is null). */
function useElapsed(since: number | null, ms: number): boolean {
  // Remembers which search ran out, so a new search starts fresh
  const [elapsedFor, setElapsedFor] = useState<number | null>(null);
  useEffect(() => {
    if (since === null) return;
    const t = setTimeout(() => setElapsedFor(since), Math.max(0, since + ms - Date.now()));
    return () => clearTimeout(t);
  }, [since, ms]);
  return since !== null && elapsedFor === since;
}
