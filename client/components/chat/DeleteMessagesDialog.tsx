"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import type { DeleteScope, IChat, IMessage } from "@/types";
import { useAuthStore } from "@/stores/authStore";
import { apiErrorMessage } from "@/lib/errors";
import { canDeleteForEveryone, deleteMessages } from "@/lib/deleting";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface DeleteMessagesDialogProps {
  chat: IChat;
  /** Empty closes the dialog */
  messages: IMessage[];
  onOpenChange: (open: boolean) => void;
  /** After a deletion went through */
  onDeleted?: () => void;
}

/**
 * Asks who a deletion is for. "Delete for everyone" shows only when it applies to
 * every message picked: your own, or anyone's if you're a group admin.
 */
export function DeleteMessagesDialog({
  chat,
  messages,
  onOpenChange,
  onDeleted,
}: DeleteMessagesDialogProps) {
  const me = useAuthStore((s) => s.user?._id ?? "");
  const [busy, setBusy] = useState<DeleteScope | null>(null);

  const count = messages.length;
  const forEveryone = canDeleteForEveryone(messages, chat, me);
  const othersIncluded = messages.some((m) => m.sender._id !== me);
  const what = count === 1 ? "this message" : `${count} messages`;

  async function run(scope: DeleteScope) {
    setBusy(scope);
    try {
      await deleteMessages(chat._id, messages, scope);
      onDeleted?.();
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, "Couldn't delete. Try again"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog
      open={count > 0}
      onOpenChange={(open) => !busy && onOpenChange(open)}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete {what}?</DialogTitle>
          <DialogDescription>
            {forEveryone
              ? othersIncluded
                ? "As an admin you can remove it for everyone. It will say “Removed by an admin”."
                : "Delete for everyone removes it from every device in this chat and leaves a “Message deleted” note."
              : "It's removed from your devices only. Others in the chat still see it."}{" "}
            Nothing can undo a screenshot or copy someone already made.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:justify-end">
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={!!busy}
          >
            Cancel
          </Button>
          <Button
            variant="outline"
            onClick={() => void run("me")}
            disabled={!!busy}
          >
            {busy === "me" && <Loader2 className="animate-spin" />}
            Delete for me
          </Button>
          {forEveryone && (
            <Button
              variant="destructive"
              onClick={() => void run("everyone")}
              disabled={!!busy}
            >
              {busy === "everyone" && <Loader2 className="animate-spin" />}
              Delete for everyone
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
