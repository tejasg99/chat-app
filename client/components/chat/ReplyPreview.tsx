"use client";

import { ImageIcon, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { MessageType } from "@/types";

interface ReplyPreviewProps {
  senderName: string;
  content: string;
  messageType: MessageType;
  isDeleted: boolean;
  /** Sent before you joined, so there's nothing to show */
  isHidden?: boolean;
  /** With isHidden: from before you cleared the chat */
  isCleared?: boolean;
  /** When provided, shows a close button (the composer's "replying to" bar) */
  onClose?: () => void;
  className?: string;
}

export function ReplyPreview({
  senderName,
  content,
  messageType,
  isDeleted,
  isHidden = false,
  isCleared = false,
  onClose,
  className,
}: ReplyPreviewProps) {
  const isPhoto = messageType === "image" && !isDeleted && !isHidden;
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-lg border-l-2 border-input bg-raised py-1.5 pr-1.5 pl-3",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        {!isHidden && (
          <p className="truncate text-xs font-medium text-subtle">
            {onClose ? `Replying to ${senderName}` : senderName}
          </p>
        )}
        <p className="flex items-center gap-1 truncate text-sm text-muted-foreground">
          {isPhoto && (
            <ImageIcon
              aria-hidden="true"
              className="size-4 shrink-0 stroke-[1.5]"
            />
          )}
          <span className="truncate">
            {isHidden
              ? isCleared
                ? "A message you cleared"
                : "A message from before you joined"
              : isDeleted
                ? "Message deleted"
                : isPhoto
                  ? "Photo"
                  : content}
          </span>
        </p>
      </div>

      {onClose && (
        <button
          type="button"
          onClick={onClose}
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-raised-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11"
          aria-label="Cancel reply"
        >
          <X className="size-4 stroke-[1.5]" />
        </button>
      )}
    </div>
  );
}
