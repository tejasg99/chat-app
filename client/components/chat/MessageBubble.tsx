"use client";

import { useState } from "react";
import { format } from "date-fns";
import {
  Trash2,
  Reply,
  MoreHorizontal,
  Flag,
  Check,
  CheckCheck,
  Clock,
  AlertCircle,
  Pencil,
} from "lucide-react";
import { cn } from "@/lib/utils";

import { IMessage, IOutgoingMessage } from "@/types";
import type { Receipt } from "@/lib/receipts";
import { discardMessage, retryMessage } from "@/lib/messaging";
import { systemText } from "@/lib/systemMessage";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useAuthStore } from "@/stores/authStore";
import { getSocket } from "@/lib/socket";
import { UserAvatar } from "@/components/user/UserAvatar";
import { ReplyPreview } from "./ReplyPreview";
import { ReactionPicker } from "./ReactionPicker";
import { ReportModal } from "@/components/modals/ReportModal";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ImageMessage } from "./ImageMessage";

interface MessageBubbleProps {
  message: IMessage;
  chatId: string;
  isGrouped: boolean; // same sender as previous message (within time window)
  onReply: (message: IMessage) => void;
  onReact: (messageId: string, emoji: string) => void;
  /** Start editing one of your text messages */
  onEdit?: (message: IMessage) => void;
  /** Set while the message is still being sent (or failed to send) */
  outgoing?: IOutgoingMessage;
  /** Delivery state of your own confirmed messages */
  receipt?: Receipt;
  /** Groups: show "Seen by N" under this message */
  showSeenBy?: boolean;
}

function ReceiptTicks({ receipt }: { receipt: Receipt }) {
  const label =
    receipt.status === "seen"
      ? "Seen"
      : receipt.status === "delivered"
        ? "Delivered"
        : "Sent";
  const Icon = receipt.status === "sent" ? Check : CheckCheck;
  return (
    <Icon
      role="img"
      aria-label={label}
      className={cn(
        "w-3.5 h-3.5",
        receipt.status === "seen"
          ? "text-brand-primary"
          : "text-muted-foreground",
      )}
    />
  );
}

function SeenBy({ receipt }: { receipt: Receipt }) {
  if (receipt.seenBy.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="text-[10px] text-muted-foreground hover:text-foreground transition-smooth"
        >
          Seen by {receipt.seenBy.length}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-48 p-2 bg-surface-container-lowest border-0 shadow-ambient rounded-xl"
      >
        <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
          Seen by
        </p>
        <ul>
          {receipt.seenBy.map((member) => (
            <li
              key={member._id}
              className="px-2 py-1 text-sm text-foreground truncate"
            >
              {member.name}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function MessageBubble({
  message,
  chatId,
  isGrouped,
  onReply,
  onReact,
  onEdit,
  outgoing,
  receipt,
  showSeenBy = false,
}: MessageBubbleProps) {
  const currentUser = useAuthStore((s) => s.user);
  const [showActions, setShowActions] = useState(false);
  const [showReport, setShowReport] = useState(false);

  const isOwn = message.sender._id === currentUser?._id;
  const isDeleted = message.isDeleted;
  const isSystem = message.type === "system";
  const isImage = message.type === "image" && !isDeleted && !!message.content;
  const isPending = !!outgoing;
  const failed = outgoing?.status === "failed";
  const uploading =
    outgoing?.type === "image" && outgoing.status === "sending"
      ? (outgoing.progress ?? 0)
      : null;

  // ── System message ────────────────────────────────────────────────────────
  if (isSystem) {
    return (
      <div className="flex justify-center py-1">
        <span className="text-xs text-muted-foreground bg-surface-container px-3 py-1 rounded-full text-center">
          {systemText(message, currentUser?._id ?? "")}
        </span>
      </div>
    );
  }

  function handleDelete() {
    getSocket().emit("message:delete", { messageId: message._id, chatId });
  }

  // ── Reaction summary ──────────────────────────────────────────────────────
  const reactionSummary = message.reactions.reduce<
    { emoji: string; count: number; includedMe: boolean }[]
  >((acc, r) => {
    if (r.reactedBy.length === 0) return acc;
    acc.push({
      emoji: r.emoji,
      count: r.reactedBy.length,
      includedMe: currentUser ? r.reactedBy.includes(currentUser._id) : false,
    });
    return acc;
  }, []);

  return (
    <>
      <div
        className={cn(
          "flex gap-2.5 group",
          isOwn ? "flex-row-reverse" : "flex-row",
          isGrouped ? "mt-1" : "mt-4",
        )}
        onMouseEnter={() => setShowActions(!isPending)}
        onMouseLeave={() => setShowActions(false)}
      >
        {/* Avatar */}
        {!isOwn && (
          <div className="w-8 shrink-0 self-end">
            {!isGrouped && (
              <UserAvatar
                name={message.sender.name}
                avatar={message.sender.avatar}
                size="sm"
              />
            )}
          </div>
        )}

        {/* Bubble column */}
        <div
          className={cn(
            "flex flex-col max-w-[70%]",
            isOwn ? "items-end" : "items-start",
          )}
        >
          {/* Sender name */}
          {!isOwn && !isGrouped && (
            <span className="text-xs font-medium text-muted-foreground mb-1 ml-1">
              {message.sender.name}
            </span>
          )}

          {/* Reply banner */}
          {message.replyTo && !isDeleted && (
            <div className="mb-1 max-w-full">
              <ReplyPreview
                senderName={message.replyTo.sender?.name || "Unknown"}
                content={message.replyTo.content}
                messageType={message.replyTo.type}
                isDeleted={message.replyTo.isDeleted}
              />
            </div>
          )}

          {/* Bubble row + actions */}
          <div
            className={cn(
              "flex items-end gap-2",
              isOwn ? "flex-row-reverse" : "flex-row",
            )}
          >
            {/* Action buttons (none until the server has the message) */}
            {!isPending && (
              <div
                className={cn(
                  "flex items-center gap-1 mb-1 transition-smooth",
                  showActions ? "opacity-100" : "opacity-0 pointer-events-none",
                )}
              >
                {!isDeleted && (
                  <ReactionPicker
                    onReact={(emoji) => onReact(message._id, emoji)}
                    side="top"
                    align={isOwn ? "end" : "start"}
                  />
                )}

                {!isDeleted && (
                  <button
                    onClick={() => onReply(message)}
                    className="
                    w-7 h-7 rounded-full
                    bg-surface-container-low hover:bg-surface-container
                    flex items-center justify-center
                    transition-smooth text-muted-foreground
                  "
                    aria-label="Reply"
                  >
                    <Reply className="w-3.5 h-3.5" />
                  </button>
                )}

                {/* More actions dropdown */}
                {!isDeleted && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        className="
                        w-7 h-7 rounded-full
                        bg-surface-container-low hover:bg-surface-container
                        flex items-center justify-center
                        transition-smooth text-muted-foreground
                      "
                        aria-label="More options"
                      >
                        <MoreHorizontal className="w-3.5 h-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      className="
                      bg-surface-container-lowest
                      border-0 shadow-ambient rounded-xl
                    "
                    >
                      {/* Edit — own text messages only */}
                      {isOwn && message.type === "text" && onEdit && (
                        <DropdownMenuItem
                          onClick={() => onEdit(message)}
                          className="
                          gap-2 px-3 py-2.5 rounded-lg
                          text-sm text-foreground
                          hover:bg-surface-container-low cursor-pointer
                        "
                        >
                          <Pencil className="w-4 h-4" />
                          Edit message
                        </DropdownMenuItem>
                      )}

                      {/* Delete — own messages only */}
                      {isOwn && (
                        <>
                          <DropdownMenuItem
                            onClick={handleDelete}
                            className="
                            gap-2 px-3 py-2.5 rounded-lg
                            text-sm text-destructive
                            hover:bg-surface-container-low cursor-pointer
                          "
                          >
                            <Trash2 className="w-4 h-4" />
                            Delete message
                          </DropdownMenuItem>
                          <DropdownMenuSeparator className="bg-surface-container-high mx-2" />
                        </>
                      )}

                      {/* Report — other messages only */}
                      {!isOwn && (
                        <DropdownMenuItem
                          onClick={() => setShowReport(true)}
                          className="
                          gap-2 px-3 py-2.5 rounded-lg
                          text-sm text-destructive
                          hover:bg-surface-container-low cursor-pointer
                        "
                        >
                          <Flag className="w-4 h-4" />
                          Report message
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )}

            {/* Bubble */}
            <div
              className={cn(
                "relative rounded-[20px] wrap-break-word",
                isPending && !failed && "opacity-70",
                failed && "ring-1 ring-destructive",
                isImage ? "p-1" : "px-4 py-2.5",
                isDeleted
                  ? "bg-surface-container italic text-muted-foreground text-sm"
                  : isOwn
                    ? "bg-brand-primary text-on-primary"
                    : "bg-surface-container-high text-on-surface",
              )}
            >
              {isDeleted ? (
                <span>This message was deleted</span>
              ) : isImage ? (
                <>
                  <ImageMessage
                    src={message.content}
                    size={message.image}
                    senderName={message.sender.name}
                  />
                  {uploading !== null && (
                    <div
                      className="absolute inset-x-3 bottom-3 h-1 rounded-full bg-black/30 overflow-hidden"
                      role="progressbar"
                      aria-label="Uploading image"
                      aria-valuenow={Math.round(uploading * 100)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="h-full bg-white transition-[width]"
                        style={{ width: `${Math.round(uploading * 100)}%` }}
                      />
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm leading-relaxed whitespace-pre-wrap">
                  {message.content}
                </p>
              )}
            </div>
          </div>

          {/* Reactions */}
          {reactionSummary.length > 0 && (
            <div
              className={cn(
                "flex flex-wrap gap-1 mt-1",
                isOwn ? "justify-end mr-1" : "justify-start ml-1",
              )}
            >
              {reactionSummary.map(({ emoji, count, includedMe }) => (
                <button
                  key={emoji}
                  onClick={() => onReact(message._id, emoji)}
                  className={cn(
                    "flex items-center gap-1 px-2 py-0.5 rounded-full text-xs transition-smooth",
                    includedMe
                      ? "bg-brand-primary-container text-on-primary"
                      : "bg-surface-container hover:bg-surface-container-high text-on-surface",
                  )}
                >
                  <span>{emoji}</span>
                  <span className="font-medium">{count}</span>
                </button>
              ))}
            </div>
          )}

          {/* Timestamp */}
          <div
            className={cn(
              "flex items-center gap-1.5 mt-1 px-1",
              isOwn ? "flex-row-reverse" : "flex-row",
            )}
          >
            {failed ? (
              <span className="flex items-center gap-1.5 text-[10px] text-destructive">
                <AlertCircle className="w-3 h-3" />
                Not sent
                <button
                  type="button"
                  onClick={() => retryMessage(outgoing.clientId)}
                  className="font-semibold underline-offset-2 hover:underline"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => discardMessage(outgoing.clientId)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  Discard
                </button>
              </span>
            ) : (
              <>
                <span className="text-[10px] text-muted-foreground">
                  {format(new Date(message.createdAt), "HH:mm")}
                </span>
                {message.editedAt && !isDeleted && (
                  <span
                    className="text-[10px] text-muted-foreground"
                    title={`Edited ${format(new Date(message.editedAt), "MMM d, HH:mm")}`}
                  >
                    edited
                  </span>
                )}
                {isPending && (
                  <Clock
                    role="img"
                    aria-label="Sending"
                    className="w-3 h-3 text-muted-foreground"
                  />
                )}
                {receipt && !isDeleted && <ReceiptTicks receipt={receipt} />}
                {receipt && showSeenBy && !isDeleted && (
                  <SeenBy receipt={receipt} />
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Report modal — rendered outside bubble div to avoid z-index issues */}
      <ReportModal
        open={showReport}
        onOpenChange={setShowReport}
        targetType="message"
        targetId={message._id}
        targetLabel={`Message from ${message.sender.name}`}
      />
    </>
  );
}
