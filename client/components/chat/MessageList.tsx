"use client";

import {
  Fragment,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  useState,
} from "react";
import { ArrowDown, Loader2 } from "lucide-react";

import { useMessages } from "@/hooks/useMessages";
import { useAuthStore } from "@/stores/authStore";
import { useOutboxStore } from "@/stores/outboxStore";
import { receiptFor } from "@/lib/receipts";
import { dayLabel, isNewDay } from "@/lib/dates";
import { IChat, IMessage, IOutgoingMessage } from "@/types";
import { MessageBubble } from "./MessageBubble";
import { InfiniteScrollTrigger } from "@/components/shared/InfiniteScrollTrigger";
import { MessageListSkeleton } from "@/components/skeletons/MessageListSkeleton";
import { EmptyMessages } from "@/components/empty-states/EmptyMessages";

interface MessageListProps {
  chat: IChat;
  chatName: string;
  onReply: (message: IMessage) => void;
  /** Absent when nobody can react: one side of a direct chat blocked the other */
  onReact?: (messageId: string, emoji: string) => void;
  onEdit: (message: IMessage) => void;
  onDelete?: (message: IMessage) => void;
  onStartSelect?: (message: IMessage) => void;
  /** Ids picked while selecting several messages; null when not selecting */
  selected?: Set<string> | null;
  onToggleSelect?: (message: IMessage) => void;
}

const NO_OUTGOING: IOutgoingMessage[] = [];

/** A pending message shaped like a message so it renders as a bubble. */
function asMessage(m: IOutgoingMessage, sender: IMessage["sender"]): IMessage {
  return {
    _id: m.clientId,
    chat: m.chatId,
    sender,
    content: m.type === "image" ? (m.previewUrl ?? "") : m.content,
    type: m.type,
    image: m.image ?? null,
    replyTo: m.replyTo,
    reactions: [],
    isDeleted: false,
    clientId: m.clientId,
    createdAt: m.createdAt,
  };
}

// Messages within 5 minutes of each other from the same sender are "grouped"
const GROUP_THRESHOLD_MS = 5 * 60 * 1000;

function shouldGroup(
  current: IMessage,
  previous: IMessage | undefined,
): boolean {
  if (!previous) return false;
  if (current.sender._id !== previous.sender._id) return false;
  if (
    current.type === "system" ||
    previous.type === "system" ||
    isNewDay(current.createdAt, previous.createdAt)
  )
    return false;
  const diff =
    new Date(current.createdAt).getTime() -
    new Date(previous.createdAt).getTime();
  return diff < GROUP_THRESHOLD_MS;
}

export function MessageList({
  chat,
  chatName,
  onReply,
  onReact,
  onEdit,
  onDelete,
  onStartSelect,
  selected = null,
  onToggleSelect,
}: MessageListProps) {
  const chatId = chat._id;
  const currentUser = useAuthStore((s) => s.user);
  const outgoing = useOutboxStore((s) => s.byChat[chatId] ?? NO_OUTGOING);
  const { messages, isLoading, isFetchingOlder, hasMore, loadOlder } =
    useMessages(chatId);

  // Pending sends render after everything the server has confirmed
  const pending = useMemo(
    () =>
      currentUser
        ? outgoing.map((m) =>
            asMessage(m, {
              _id: currentUser._id,
              name: currentUser.name,
              avatar: currentUser.avatar,
            }),
          )
        : [],
    [outgoing, currentUser],
  );
  const outgoingById = useMemo(
    () => new Map(outgoing.map((m) => [m.clientId, m])),
    [outgoing],
  );
  const items = useMemo(() => {
    // The confirmed copy may land a moment before its pending one is retired
    const confirmed = new Set(messages.map((m) => m.clientId).filter(Boolean));
    return [...messages, ...pending.filter((m) => !confirmed.has(m.clientId))];
  }, [messages, pending]);

  // "Seen by N" goes under your latest delivered message only
  const lastOwnId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (
        m.sender._id === currentUser?._id &&
        !m.isDeleted &&
        m.type !== "system"
      ) {
        return messages[i]._id;
      }
    }
    return null;
  }, [messages, currentUser?._id]);

  const listRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const prevScrollHeightRef = useRef<number>(0);
  const isNearBottomRef = useRef(true);
  // Rendered state of the same thing, for the "jump to latest" button
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);

  // Count messages from others that arrive while you're scrolled up. Older
  // pages are prepended, so only a change of the newest id means new arrivals.
  const lastId = messages.at(-1)?._id;
  const [tracked, setTracked] = useState({ lastId, length: messages.length });
  if (lastId !== tracked.lastId) {
    setTracked({ lastId, length: messages.length });
    if (tracked.lastId && !atBottom) {
      const arrived = messages
        .slice(Math.max(0, tracked.length))
        .filter(
          (m) => m.sender._id !== currentUser?._id && m.type !== "system",
        ).length;
      if (arrived > 0) setNewCount((n) => n + arrived);
    }
  }

  // ── Scroll to bottom on initial load ─────────────────────────────────────
  const hasMessages = items.length > 0;
  useEffect(() => {
    if (!isLoading && hasMessages) {
      bottomRef.current?.scrollIntoView({ behavior: "instant" });
    }
  }, [isLoading, hasMessages]);

  // ── Auto-scroll on new messages (only if near bottom) ────────────────────
  useEffect(() => {
    if (isNearBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length]);

  // ── Always show what you just sent ────────────────────────────────────────
  const outgoingCount = outgoing.length;
  const prevOutgoingRef = useRef(outgoingCount);
  useEffect(() => {
    if (outgoingCount > prevOutgoingRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
    prevOutgoingRef.current = outgoingCount;
  }, [outgoingCount]);

  // ── Save scroll height before prepending older messages ───────────────────
  const handleLoadOlder = useCallback(async () => {
    if (!listRef.current) return;
    // Save scroll height BEFORE prepend
    prevScrollHeightRef.current = listRef.current.scrollHeight;
    await loadOlder();
  }, [loadOlder]);

  // ── Restore scroll position after prepend ────────────────────────────────
  useEffect(() => {
    if (
      !isFetchingOlder &&
      prevScrollHeightRef.current > 0 &&
      listRef.current
    ) {
      const newScrollHeight = listRef.current.scrollHeight;
      const diff = newScrollHeight - prevScrollHeightRef.current;
      listRef.current.scrollTop += diff;
      prevScrollHeightRef.current = 0;
    }
  }, [isFetchingOlder, messages.length]);

  // ── Track if user is near bottom ─────────────────────────────────────────
  const handleScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distanceFromBottom < 100;
    isNearBottomRef.current = near;
    setAtBottom((was) => (was === near ? was : near));
    if (near) setNewCount((n) => (n === 0 ? n : 0));
  }, []);

  const jumpToLatest = useCallback(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    setNewCount(0);
  }, []);

  // ── Loading skeleton ──────────────────────────────────────────────────────
  if (isLoading) {
    return (
      <div className="flex-1 overflow-hidden">
        <MessageListSkeleton count={8} />
      </div>
    );
  }

  // ── Empty state ───────────────────────────────────────────────────────────
  if (items.length === 0) {
    return <EmptyMessages chatName={chatName} />;
  }

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={listRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 pt-4 pb-2"
      >
        {/* role=log: screen readers announce new messages as they arrive */}
        <div role="log" aria-label="Messages" className="mx-auto max-w-3xl">
          {/* Infinite scroll sentinel — sits at top */}
          {hasMore && (
            <InfiniteScrollTrigger
              onTrigger={handleLoadOlder}
              isLoading={isFetchingOlder}
              className="h-1"
            />
          )}

          {/* Older messages spinner */}
          {isFetchingOlder && (
            <div className="flex justify-center py-3">
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            </div>
          )}

          {/* Messages */}
          {items.map((message, index) => {
            const previous = index > 0 ? items[index - 1] : undefined;
            const next = items[index + 1];
            const outgoingEntry = outgoingById.get(message._id);
            const isOwn = message.sender._id === currentUser?._id;
            const startsDay = isNewDay(message.createdAt, previous?.createdAt);

            return (
              <Fragment key={message.clientId ?? message._id}>
                {startsDay && (
                  <div
                    className="flex justify-center pt-6 pb-2"
                    role="separator"
                    aria-label={dayLabel(new Date(message.createdAt))}
                  >
                    <span className="doodle-pill px-2.5 py-0.5 text-xs font-medium">
                      {dayLabel(new Date(message.createdAt))}
                    </span>
                  </div>
                )}
                <MessageBubble
                  message={message}
                  chatId={chatId}
                  notEncrypted={
                    !!chat.encryptedAt &&
                    !message.encrypted &&
                    !message.isDeleted &&
                    !outgoingEntry
                  }
                  isGrouped={shouldGroup(message, previous)}
                  groupedWithNext={!!next && shouldGroup(next, message)}
                  showSender={chat.type === "group"}
                  onReply={onReply}
                  onReact={onReact}
                  // Text from before encryption can't be edited any more: it's been readable
                  onEdit={
                    chat.encryptedAt && !message.encrypted ? undefined : onEdit
                  }
                  outgoing={outgoingEntry}
                  receipt={
                    isOwn && !outgoingEntry && currentUser
                      ? receiptFor(message.createdAt, chat, currentUser._id)
                      : undefined
                  }
                  showSeenBy={
                    chat.type === "group" && message._id === lastOwnId
                  }
                  onDelete={outgoingEntry ? undefined : onDelete}
                  onStartSelect={outgoingEntry ? undefined : onStartSelect}
                  selection={
                    selected && !outgoingEntry
                      ? {
                          selected: selected.has(message._id),
                          onToggle: () => onToggleSelect?.(message),
                        }
                      : undefined
                  }
                />
              </Fragment>
            );
          })}
        </div>
        {/* Invisible bottom anchor */}
        <div ref={bottomRef} className="h-1" />
      </div>

      {!atBottom && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute right-4 bottom-3 flex h-9 animate-rise items-center gap-2 rounded-full border border-border bg-popover px-3 text-sm text-foreground shadow-float transition-colors outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
          aria-label={
            newCount > 0 ? `Jump to latest, ${newCount} new` : "Jump to latest"
          }
        >
          {newCount > 0 && (
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground tabular-nums">
              {newCount > 99 ? "99+" : newCount}
            </span>
          )}
          <ArrowDown className="size-4 stroke-[1.5]" />
        </button>
      )}
    </div>
  );
}
