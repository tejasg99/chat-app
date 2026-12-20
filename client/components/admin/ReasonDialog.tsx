"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { buttonVariants } from "@/components/ui/button";

export interface ReasonRequest {
  title: string;
  description: string;
  confirmLabel: string;
  /** Unbanning may go without a reason; banning and opening an email may not */
  required: boolean;
  destructive?: boolean;
  onConfirm: (reason: string) => Promise<void> | void;
}

/** Asks a moderator why, for the moderation log (S33). */
export function ReasonDialog({
  request,
  onClose,
}: {
  request: ReasonRequest | null;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    setReason("");
    setError(null);
    onClose();
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!request) return;
    if (request.required && reason.trim().length < 3) return setError("Say why, in a few words");
    setBusy(true);
    try {
      await request.onConfirm(reason.trim());
      close();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{request?.title}</DialogTitle>
          <DialogDescription>{request?.description}</DialogDescription>
        </DialogHeader>
        <form method="post" onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="moderation-reason">
              Reason{request?.required ? "" : " (optional)"}
            </Label>
            <Textarea
              id="moderation-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              rows={3}
              aria-invalid={!!error}
              aria-describedby={error ? "moderation-reason-error" : "moderation-reason-hint"}
            />
            {error ? (
              <p id="moderation-reason-error" role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : (
              <p id="moderation-reason-hint" className="text-xs text-muted-foreground">
                Kept in the moderation log with your name.
              </p>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={close} className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Cancel
            </button>
            <Button
              type="submit"
              size="sm"
              disabled={busy}
              variant={request?.destructive ? "destructive" : "default"}
            >
              {request?.confirmLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
