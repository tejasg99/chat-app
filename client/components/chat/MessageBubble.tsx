"use client";

import { useState } from "react";
import { format } from "date-fns";
import {
  AlertCircle,
  Check,
  CheckSquare,
  Clock,
  Timer,
  Copy,
  Flag,
  ImageIcon,
  MoreHorizontal,
  Lock,
  Pencil,
  Reply,
  ShieldQuestion,
  SmilePlus,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";

import { IMessage, IOutgoingMessage, IReplyTo } from "@/types";
import type { Receipt } from "@/lib/receipts";
import { discardMessage, retryMessage } from "@/lib/messaging";
import { systemText } from "@/lib/systemMessage";
import { UNREADABLE_TEXT } from "@/lib/encryption";
import { useReadable } from "@/hooks/useReadable";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useAuthStore } from "@/stores/authStore";
import { UserAvatar } from "@/components/user/UserAvatar";
import { ReplyPreview } from "./ReplyPreview";
import { QUICK_REACTIONS, ReactionPicker } from "./ReactionPicker";
import { ReadMark } from "./ReadMark";
import { ReportModal } from "@/components/modals/ReportModal";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { ImageMessage } from "./ImageMessage";
import { SealedImage } from "./SealedImage";
import { bubble } from "./bubble";

interface MessageBubbleProps {
  message: IMessage;
  chatId: string;
  /** The chat is encrypted, but this message was sent before that */
  notEncrypted?: boolean;
  /** Same sender as the message before (within the grouping window) */
  isGrouped: boolean;
  /** Same sender as the message after: the time and receipt wait for the last one */
  groupedWithNext?: boolean;
  /** Show names and avatars (groups); DMs don't need them */
  showSender?: boolean;
  onReply: (message: IMessage) => void;
  /** Absent when reacting isn't possible (a blocked chat): existing reactions still show */
  onReact?: (messageId: string, emoji: string) => void;
  /** Start editing one of your text messages */
  onEdit?: (message: IMessage) => void;
  /** Set while the message is still being sent (or failed to send) */
  outgoing?: IOutgoingMessage;
  /** Delivery state of your own confirmed messages */
  receipt?: Receipt;
  /** Groups: show "Seen by N" under this message */
  showSeenBy?: boolean;
  /** Ask who to delete it for (DeleteMessagesDialog) */
  onDelete?: (message: IMessage) => void;
  /** Start picking several messages, with this one picked */
  onStartSelect?: (message: IMessage) => void;
  /** Set while picking messages: tapping the message picks or unpicks it */
  selection?: { selected: boolean; onToggle: () => void };
}

function SeenBy({ receipt }: { receipt: Receipt }) {
  if (receipt.seenBy.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="rounded-sm text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          Seen by {receipt.seenBy.length}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-52 p-1">
        <p className="px-2 pt-1 pb-1 text-xs text-muted-foreground">Seen by</p>
        <ul>
          {receipt.seenBy.map((member) => (
            <li
              key={member._id}
              className="flex h-9 items-center gap-2 px-2 text-sm text-foreground"
            >
              <UserAvatar name={member.name} avatar={member.avatar} size="xs" />
              <span className="truncate">{member.name}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** The quote above a reply, opened on this device when it's encrypted */
function Quote({ chatId, replyTo }: { chatId: string; replyTo: IReplyTo }) {
  const quote = useReadable({ ...replyTo, chat: chatId });
  return (
    <ReplyPreview
      senderName={quote.sender?.name || "Unknown"}
      content={quote.unreadable ? UNREADABLE_TEXT[quote.unreadable] : quote.content}
      messageType={quote.type}
      isDeleted={quote.isDeleted}
      isHidden={quote.hidden}
      isCleared={quote.cleared}
    />
  );
}

export function MessageBubble({
  message: given,
  notEncrypted = false,
  isGrouped,
  groupedWithNext = false,
  showSender = true,
  onReply,
  onReact,
  onEdit,
  outgoing,
  receipt,
  showSeenBy = false,
  onDelete,
  onStartSelect,
  selection,
}: MessageBubbleProps) {
  // From here on an encrypted message this device can open is like any other
  const message = useReadable(given);
  const { unreadable, photoKey } = message;
  const currentUser = useAuthStore((s) => s.user);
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
  const selecting = !!selection;
  const hasActions = !isPending && !isDeleted && !selecting;
  const showMeta = !groupedWithNext || failed || showSeenBy;
  const sentAt = new Date(message.createdAt);

  if (isSystem) {
    return (
      <p className="py-2 text-center text-xs text-muted-foreground">
        {systemText(message, currentUser?._id ?? "")}
      </p>
    );
  }

  function handleDelete() {
    onDelete?.(message);
  }

  function handleCopy() {
    void navigator.clipboard?.writeText(message.content);
  }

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

  const bubbleEl = (
    <div
      title={format(sentAt, "EEEE, MMMM d, HH:mm")}
      className={cn(
        bubble({
          tone: isDeleted ? "deleted" : isOwn ? "own" : "other",
          kind: isImage ? "image" : "text",
          own: isOwn,
          joinTop: isGrouped,
          joinBottom: groupedWithNext,
        }),
        isPending && !failed && "opacity-70",
        failed && "ring-2 ring-destructive",
      )}
    >
      {isDeleted ? (
        <span className="text-sm">
          {message.removedByAdmin
            ? "Removed by an admin"
            : "This message was deleted"}
        </span>
      ) : isImage ? (
        <>
          {photoKey ? (
            <SealedImage
              messageId={message._id}
              src={message.content}
              photo={photoKey}
              senderName={message.sender.name}
            />
          ) : (
            <ImageMessage
              messageId={message._id}
              src={message.content}
              size={message.image}
              senderName={message.sender.name}
            />
          )}
          {uploading !== null && (
            <div
              className="absolute inset-x-3 bottom-3 h-1 overflow-hidden rounded-full bg-black/30"
              role="progressbar"
              aria-label="Uploading image"
              aria-valuenow={Math.round(uploading * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="h-full origin-left bg-white transition-transform"
                style={{ transform: `scaleX(${uploading})` }}
              />
            </div>
          )}
        </>
      ) : message.type === "image" ? (
        <span className="flex items-center gap-2 text-sm">
          <ImageIcon
            aria-hidden="true"
            className="size-4 shrink-0 stroke-[1.5]"
          />
          Photo. Accept the request to see it
        </span>
      ) : unreadable ? (
        <span className="flex items-center gap-2 text-sm">
          <Lock aria-hidden="true" className="size-4 shrink-0 stroke-[1.5]" />
          {UNREADABLE_TEXT[unreadable]}
        </span>
      ) : (
        <p className="whitespace-pre-wrap">{message.content}</p>
      )}
    </div>
  );

  return (
    <>
      <div
        data-message-id={message._id}
        {...(selection && {
          role: "checkbox",
          "aria-checked": selection.selected,
          "aria-label": `Message from ${message.sender.name}`,
          tabIndex: 0,
          onClick: selection.onToggle,
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key === " " || e.key === "Enter") {
              e.preventDefault();
              selection.onToggle();
            }
          },
        })}
        className={cn(
          "group/msg flex gap-2",
          isOwn ? "flex-row-reverse" : "flex-row",
          isGrouped ? "mt-0.5" : "mt-4",
          selection &&
            "-mx-2 cursor-pointer rounded-lg px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring",
          selection?.selected && "bg-primary/10",
        )}
      >
        {selection && (
          <span
            aria-hidden="true"
            className={cn(
              "flex size-5 shrink-0 items-center justify-center self-center rounded-full border",
              selection.selected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input bg-card",
            )}
          >
            {selection.selected && <Check className="size-3.5 stroke-[2]" />}
          </span>
        )}
        {/* Avatar column, groups only: the face sits by the last bubble of a run */}
        {!isOwn && showSender && (
          // Lifted past the reactions and time row so the face sits beside the bubble
          <div
            className={cn(
              "w-8 shrink-0 self-end",
              showMeta && (reactionSummary.length > 0 ? "mb-10" : "mb-5"),
              !showMeta && reactionSummary.length > 0 && "mb-5",
            )}
          >
            {!groupedWithNext && (
              <UserAvatar
                name={message.sender.name}
                avatar={message.sender.avatar}
                size="sm"
              />
            )}
          </div>
        )}

        <div
          className={cn(
            "flex max-w-[min(75%,560px)] min-w-0 flex-col",
            isOwn ? "items-end" : "items-start",
          )}
        >
          {!isOwn && showSender && !isGrouped && (
            <span className="mb-1 px-1 text-xs text-muted-foreground">
              {message.sender.name}
            </span>
          )}

          {message.replyTo && !isDeleted && (
            <div className="mb-1 max-w-full">
              <Quote chatId={message.chat} replyTo={message.replyTo} />
            </div>
          )}

          <div
            className={cn(
              "flex max-w-full items-center gap-1",
              isOwn ? "flex-row-reverse" : "flex-row",
            )}
          >
            {hasActions ? (
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  {/* Focusable so keyboard users can reach the menu (Shift+F10) */}
                  <div
                    tabIndex={0}
                    aria-label={`Message from ${message.sender.name}`}
                    className="max-w-full min-w-0 rounded-bubble outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background pointer-coarse:select-none"
                  >
                    {bubbleEl}
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-56">
                  {onReact && (
                    <>
                      <div className="flex justify-between px-1 pt-1 pb-1">
                        {QUICK_REACTIONS.slice(0, 6).map((emoji) => (
                          <ContextMenuItem
                            key={emoji}
                            onSelect={() => onReact(message._id, emoji)}
                            aria-label={`React ${emoji}`}
                            className="size-8 justify-center px-0 text-lg pointer-coarse:size-10"
                          >
                            {emoji}
                          </ContextMenuItem>
                        ))}
                      </div>
                      <ContextMenuSeparator />
                    </>
                  )}
                  <ContextMenuItem onSelect={() => onReply(message)}>
                    <Reply />
                    Reply
                  </ContextMenuItem>
                  {message.type === "text" && (
                    <ContextMenuItem onSelect={handleCopy}>
                      <Copy />
                      Copy text
                    </ContextMenuItem>
                  )}
                  {isOwn && message.type === "text" && onEdit && !notEncrypted && (
                    <ContextMenuItem onSelect={() => onEdit(message)}>
                      <Pencil />
                      Edit
                    </ContextMenuItem>
                  )}
                  {onStartSelect && (
                    <ContextMenuItem onSelect={() => onStartSelect(message)}>
                      <CheckSquare />
                      Select
                    </ContextMenuItem>
                  )}
                  <ContextMenuSeparator />
                  {onDelete && (
                    <ContextMenuItem
                      variant="destructive"
                      onSelect={handleDelete}
                    >
                      <Trash2 />
                      Delete
                    </ContextMenuItem>
                  )}
                  {!isOwn && (
                    <ContextMenuItem
                      variant="destructive"
                      onSelect={() => setShowReport(true)}
                    >
                      <Flag />
                      Report
                    </ContextMenuItem>
                  )}
                </ContextMenuContent>
              </ContextMenu>
            ) : (
              bubbleEl
            )}

            {/* Hover and keyboard actions. Touch uses a long press instead. */}
            {hasActions && (
              <div
                className={cn(
                  "flex shrink-0 items-center opacity-0 transition-opacity group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:hidden",
                  isOwn ? "flex-row-reverse" : "flex-row",
                )}
              >
                {onReact && (
                  <ReactionPicker
                    onReact={(emoji) => onReact(message._id, emoji)}
                    side="top"
                    align={isOwn ? "end" : "start"}
                    trigger={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Add reaction"
                      >
                        <SmilePlus />
                      </Button>
                    }
                  />
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => onReply(message)}
                  aria-label="Reply"
                >
                  <Reply />
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="More actions"
                    >
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align={isOwn ? "end" : "start"}>
                    {message.type === "text" && (
                      <DropdownMenuItem onClick={handleCopy}>
                        <Copy />
                        Copy text
                      </DropdownMenuItem>
                    )}
                    {isOwn && message.type === "text" && onEdit && !notEncrypted && (
                      <DropdownMenuItem onClick={() => onEdit(message)}>
                        <Pencil />
                        Edit
                      </DropdownMenuItem>
                    )}
                    {onStartSelect && (
                      <DropdownMenuItem onClick={() => onStartSelect(message)}>
                        <CheckSquare />
                        Select
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    {onDelete && (
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={handleDelete}
                      >
                        <Trash2 />
                        Delete
                      </DropdownMenuItem>
                    )}
                    {!isOwn && (
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => setShowReport(true)}
                      >
                        <Flag />
                        Report
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>

          {reactionSummary.length > 0 && (
            <div
              className={cn(
                "relative z-10 -mt-1 flex flex-wrap gap-1",
                isOwn ? "justify-end pr-2" : "justify-start pl-2",
              )}
            >
              {reactionSummary.map(({ emoji, count, includedMe }) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => onReact?.(message._id, emoji)}
                  disabled={!onReact}
                  aria-pressed={includedMe}
                  aria-label={`${emoji} ${count}${includedMe ? ", including you" : ""}`}
                  className={cn(
                    "flex h-6 items-center gap-1 rounded-full border px-2 text-xs tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-8",
                    includedMe
                      ? "border-primary/40 bg-card text-foreground"
                      : "border-border bg-card text-subtle enabled:hover:bg-raised",
                  )}
                >
                  <span aria-hidden="true">{emoji}</span>
                  <span aria-hidden="true">{count}</span>
                </button>
              ))}
            </div>
          )}

          {showMeta && (
            <div
              className={cn(
                "mt-1 flex items-center gap-1.5 px-1 text-xs text-muted-foreground tabular-nums",
                isOwn ? "flex-row-reverse" : "flex-row",
              )}
            >
              {failed ? (
                <span className="flex items-center gap-2 text-destructive">
                  <AlertCircle
                    className="size-4 stroke-[1.5]"
                    aria-hidden="true"
                  />
                  Not sent
                  <button
                    type="button"
                    onClick={() => retryMessage(outgoing.clientId)}
                    className="rounded-sm font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => discardMessage(outgoing.clientId)}
                    className="rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Discard
                  </button>
                </span>
              ) : (
                <>
                  {receipt && !isDeleted && (
                    <ReadMark status={receipt.status} />
                  )}
                  {isPending && (
                    <Clock
                      role="img"
                      aria-label="Sending"
                      className="size-3.5 stroke-[1.5]"
                    />
                  )}
                  {message.expiresAt && !isDeleted && (
                    <span
                      title={`Disappears ${format(new Date(message.expiresAt), "MMM d, HH:mm")}`}
                    >
                      <Timer
                        role="img"
                        aria-label={`Disappears ${format(new Date(message.expiresAt), "MMM d, HH:mm")}`}
                        className="size-3.5 stroke-[1.5]"
                      />
                    </span>
                  )}
                  <time dateTime={message.createdAt}>
                    {format(sentAt, "HH:mm")}
                  </time>
                  {message.editedAt && !isDeleted && (
                    <span
                      title={`Edited ${format(new Date(message.editedAt), "MMM d, HH:mm")}`}
                    >
                      edited
                    </span>
                  )}
                  {notEncrypted && <span>Not encrypted</span>}
                  {message.senderUnknown && !isOwn && (
                    <span title="The keys for this message came from your backup, so this device can't confirm who sent it">
                      <ShieldQuestion
                        role="img"
                        aria-label="Sender can't be confirmed"
                        className="size-3.5 stroke-[1.5]"
                      />
                    </span>
                  )}
                  {receipt && showSeenBy && !isDeleted && (
                    <SeenBy receipt={receipt} />
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <ReportModal
        open={showReport}
        onOpenChange={setShowReport}
        targetType="message"
        targetId={message._id}
        targetLabel={`Message from ${message.sender.name}`}
        message={given}
      />
    </>
  );
}
