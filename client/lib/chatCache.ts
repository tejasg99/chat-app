import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { updateLive } from "@/lib/liveQuery";
import type {
  IChat,
  IGroupInvite,
  IMessage,
  INewMessage,
  IReaction,
  IReadState,
  PaginatedMessages,
  ReceiptPayload,
} from "@/types";

/*
 * Server data lives in the TanStack Query cache:
 *   ["chats"]             IChat[], newest activity first
 *   ["invites"]           IGroupInvite[], group invites waiting for an answer
 *   ["messages", chatId]  infinite query; pages[0] is the newest page and each
 *                         page lists messages newest-first, as the API sends them
 *
 * Socket events and mutation results go through the pure updaters below, so
 * every path that changes a chat or message changes it the same way.
 */

export const chatKeys = {
  list: ["chats"] as const,
  messages: (chatId: string) => ["messages", chatId] as const,
  allMessages: ["messages"] as const,
};

/** IGroupInvite[], newest first */
export const inviteKeys = { list: ["invites"] as const };

export type MessagePages = InfiniteData<PaginatedMessages, string | undefined>;

const time = (iso: string | null | undefined): number =>
  iso ? Date.parse(iso) : 0;

// ─── Chat list ────────────────────────────────────────────────────────────────

const activityAt = (chat: IChat): number =>
  Math.max(time(chat.lastMessage?.createdAt), time(chat.createdAt));

const byActivity = (a: IChat, b: IChat) => activityAt(b) - activityAt(a);

/**
 * Adds a chat or replaces the stored copy. Broadcast copies carry no
 * per-user fields (unreadCount, blockedByOther), so the ones we have are kept.
 */
export function upsertChat(list: IChat[] | undefined, chat: IChat): IChat[] {
  const current = list ?? [];
  const existing = current.find((c) => c._id === chat._id);
  const merged: IChat = {
    ...chat,
    unreadCount: chat.unreadCount ?? existing?.unreadCount ?? 0,
    blockedByOther: chat.blockedByOther ?? existing?.blockedByOther ?? false,
    // A broadcast can be older than the newest message we already have
    lastMessage:
      existing?.lastMessage &&
      time(existing.lastMessage.createdAt) > time(chat.lastMessage?.createdAt)
        ? existing.lastMessage
        : chat.lastMessage,
  };
  const rest = current.filter((c) => c._id !== chat._id);
  return [...rest, merged].sort(byActivity);
}

export function removeChat(
  list: IChat[] | undefined,
  chatId: string,
): IChat[] | undefined {
  return list?.filter((c) => c._id !== chatId);
}

/** Moves a member's read/delivered marks forward (never back). */
function advanceState(
  states: IReadState[],
  userId: string,
  marks: { read?: string; delivered?: string },
): IReadState[] {
  const later = (current: string | null | undefined, next?: string) =>
    next && time(next) > time(current) ? next : current;

  const existing = states.find((s) => s.user === userId) ?? {
    user: userId,
    lastReadAt: null,
    lastDeliveredAt: null,
  };
  const lastReadAt = later(existing.lastReadAt, marks.read);
  // Reading something means it was delivered
  const lastDeliveredAt = later(
    later(existing.lastDeliveredAt, marks.delivered),
    marks.read,
  );
  if (
    lastReadAt === existing.lastReadAt &&
    lastDeliveredAt === existing.lastDeliveredAt
  ) {
    return states;
  }
  return [
    ...states.filter((s) => s.user !== userId),
    { user: userId, lastReadAt, lastDeliveredAt },
  ];
}

/**
 * A new message arrived: it becomes the preview, the chat moves to the top,
 * and the unread count goes up unless it's yours, a system notice, or you're
 * looking at it.
 * Returns undefined for a chat we don't have, so the caller can refetch.
 *
 * `reapplying`: the list was just fetched and may include this message already.
 * If its preview is as new as the message, so is its unread count.
 */
export function applyNewMessage(
  list: IChat[] | undefined,
  message: INewMessage,
  {
    currentUserId,
    viewing,
    reapplying = false,
  }: { currentUserId: string; viewing: boolean; reapplying?: boolean },
): IChat[] | undefined {
  const chat = list?.find((c) => c._id === message.chat);
  if (!list || !chat) return undefined;
  if (chat.lastMessage?._id === message._id) return list;

  const counts =
    message.sender._id !== currentUserId && message.type !== "system";
  let readStates = chat.readStates ?? [];
  // Sending implies the sender has read everything before it, but working that out
  // for someone who keeps it private (a state without the field) would tell on them
  const known = readStates.find((s) => s.user === message.sender._id);
  if (!known || known.lastReadAt !== undefined) {
    readStates = advanceState(readStates, message.sender._id, {
      read: message.createdAt,
    });
  }
  for (const userId of message.deliveredTo ?? []) {
    readStates = advanceState(readStates, userId, {
      delivered: message.createdAt,
    });
  }

  const isNewer = time(message.createdAt) >= time(chat.lastMessage?.createdAt);
  const alreadyCounted = reapplying && !isNewer;
  const updated: IChat = {
    ...chat,
    lastMessage: isNewer ? message : chat.lastMessage,
    readStates,
    unreadCount:
      (chat.unreadCount ?? 0) + (counts && !viewing && !alreadyCounted ? 1 : 0),
  };
  return [...list.filter((c) => c._id !== chat._id), updated].sort(byActivity);
}

/** A member read (or received) the chat up to `at`. Your own read clears your badge. */
export function applyReceipt(
  list: IChat[] | undefined,
  { chatId, userId, at }: ReceiptPayload,
  kind: "read" | "delivered",
  currentUserId: string,
): IChat[] | undefined {
  return list?.map((chat) => {
    if (chat._id !== chatId) return chat;
    const readStates = advanceState(
      chat.readStates ?? [],
      userId,
      kind === "read" ? { read: at } : { delivered: at },
    );
    const clearsBadge = kind === "read" && userId === currentUserId;
    if (readStates === chat.readStates && !clearsBadge) return chat;
    return { ...chat, readStates, ...(clearsBadge && { unreadCount: 0 }) };
  });
}

/** Someone's presence is hidden from you now: forget what the list says about it. */
export function hidePresence(
  list: IChat[] | undefined,
  userId: string,
): IChat[] | undefined {
  return list?.map((chat) =>
    chat.members.some(
      (m) => m._id === userId && (m.lastSeen || m.isOnline !== undefined),
    )
      ? {
          ...chat,
          members: chat.members.map((m) =>
            m._id === userId
              ? { ...m, isOnline: undefined, lastSeen: undefined }
              : m,
          ),
        }
      : chat,
  );
}

/** Unread messages across chats. Requests don't count: strangers can't make a badge. */
export const unreadTotal = (list: IChat[] | undefined): number =>
  (list ?? []).reduce(
    (n, c) => n + (c.request === "incoming" ? 0 : (c.unreadCount ?? 0)),
    0,
  );

// ─── Group invites ────────────────────────────────────────────────────────────

export const upsertInvite = (
  list: IGroupInvite[] | undefined,
  invite: IGroupInvite,
) => [invite, ...(list ?? []).filter((i) => i.chatId !== invite.chatId)];

export const removeInvite = (
  list: IGroupInvite[] | undefined,
  chatId: string,
) => list?.filter((i) => i.chatId !== chatId);

export function clearUnread(
  list: IChat[] | undefined,
  chatId: string,
): IChat[] | undefined {
  return list?.map((c) =>
    c._id === chatId && c.unreadCount ? { ...c, unreadCount: 0 } : c,
  );
}

/** Turns the chat's preview into a tombstone if it was the deleted message. */
export function applyDeletedPreview(
  list: IChat[] | undefined,
  chatId: string,
  messageId: string,
): IChat[] | undefined {
  return list?.map((chat) =>
    chat._id === chatId && chat.lastMessage?._id === messageId
      ? {
          ...chat,
          lastMessage: {
            ...chat.lastMessage,
            isDeleted: true,
            content: "",
            encrypted: undefined,
          },
        }
      : chat,
  );
}

/** Swaps in the edited text if the edited message is the chat's preview. */
export function applyEditedPreview(
  list: IChat[] | undefined,
  message: IMessage,
): IChat[] | undefined {
  return list?.map((chat) =>
    chat._id === message.chat && chat.lastMessage?._id === message._id
      ? {
          ...chat,
          lastMessage: {
            ...chat.lastMessage,
            content: message.content,
            encrypted: message.encrypted,
            editedAt: message.editedAt,
          },
        }
      : chat,
  );
}

// ─── Messages ─────────────────────────────────────────────────────────────────

/** Oldest-first list for display. */
export function flattenPages(data: MessagePages | undefined): IMessage[] {
  if (!data) return [];
  return data.pages.flatMap((p) => p.messages).reverse();
}

const mapMessages = (
  data: MessagePages | undefined,
  fn: (m: IMessage) => IMessage,
): MessagePages | undefined =>
  data && {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages.map(fn),
    })),
  };

/** Adds a message to a loaded conversation, or replaces it if we have it already. */
export function addMessage(
  data: MessagePages | undefined,
  message: IMessage,
): MessagePages | undefined {
  if (!data || data.pages.length === 0) return data;
  const known = data.pages.some((p) =>
    p.messages.some((m) => m._id === message._id),
  );
  if (known)
    return mapMessages(data, (m) => (m._id === message._id ? message : m));

  const [newest, ...older] = data.pages;
  // Keep newest-first order even if messages arrive out of order
  const messages = [...newest.messages, message].sort(
    (a, b) => time(b.createdAt) - time(a.createdAt),
  );
  return { ...data, pages: [{ ...newest, messages }, ...older] };
}

export function setReactions(
  data: MessagePages | undefined,
  messageId: string,
  reactions: IReaction[],
): MessagePages | undefined {
  return mapMessages(data, (m) =>
    m._id === messageId ? { ...m, reactions } : m,
  );
}

/** New text for an edited message, and for the quote in replies to it. */
export function applyEdited(
  data: MessagePages | undefined,
  edited: IMessage,
): MessagePages | undefined {
  return mapMessages(data, (m) => {
    if (m._id === edited._id) {
      return {
        ...m,
        content: edited.content,
        encrypted: edited.encrypted,
        editedAt: edited.editedAt,
      };
    }
    if (m.replyTo?._id === edited._id) {
      const { encrypted, clientId } = edited;
      return {
        ...m,
        replyTo: {
          ...m.replyTo,
          content: edited.content,
          encrypted: encrypted && {
            ciphertext: encrypted.ciphertext,
            commitment: encrypted.commitment,
            clientId: clientId ?? "",
          },
        },
      };
    }
    return m;
  });
}

/** Tombstones the message, and blanks the quoted text in replies to it. */
export function markDeleted(
  data: MessagePages | undefined,
  messageId: string,
  removedByAdmin = false,
): MessagePages | undefined {
  return mapMessages(data, (m) => {
    if (m._id === messageId) {
      return {
        ...m,
        isDeleted: true,
        content: "",
        encrypted: undefined,
        reactions: [],
        image: null,
        editedAt: null,
        ...(removedByAdmin && { removedByAdmin: true }),
      };
    }
    if (m.replyTo?._id === messageId) {
      return {
        ...m,
        replyTo: { ...m.replyTo, isDeleted: true, content: "", encrypted: undefined },
      };
    }
    return m;
  });
}

// ─── Bound to a QueryClient ───────────────────────────────────────────────────

export function chatCache(queryClient: QueryClient) {
  // Not setQueryData: a request in flight would overwrite the change (lib/liveQuery.ts).
  // `reapply` is for updates that would count twice if the response has them already.
  const setList = (
    fn: (list: IChat[] | undefined) => IChat[] | undefined,
    reapply: (list: IChat[] | undefined) => IChat[] | undefined = fn,
  ) => updateLive<IChat[]>(queryClient, chatKeys.list, fn, reapply);
  const setMessages = (
    chatId: string,
    fn: (data: MessagePages | undefined) => MessagePages | undefined,
  ) => updateLive<MessagePages>(queryClient, chatKeys.messages(chatId), fn);

  return {
    getChats: () => queryClient.getQueryData<IChat[]>(chatKeys.list),
    getChat: (chatId: string) =>
      queryClient
        .getQueryData<IChat[]>(chatKeys.list)
        ?.find((c) => c._id === chatId),
    setList,
    setMessages,
    setInvites: (
      fn: (list: IGroupInvite[] | undefined) => IGroupInvite[] | undefined,
    ) => updateLive<IGroupInvite[]>(queryClient, inviteKeys.list, fn),
    upsertChat: (chat: IChat) => setList((list) => upsertChat(list, chat)),
    removeChat: (chatId: string) => {
      setList((list) => removeChat(list, chatId));
      queryClient.removeQueries({ queryKey: chatKeys.messages(chatId) });
    },
    /** A message was edited: its bubble, quotes of it and the chat preview. */
    applyEdited: (message: IMessage) => {
      setMessages(message.chat, (data) => applyEdited(data, message));
      setList((list) => applyEditedPreview(list, message));
    },
    /**
     * Messages are gone for you: deleted for yourself ("deleted") or expired ("drop").
     * Fixes the preview from what's loaded; returns true when the list should be refetched.
     */
    removeMessages: (
      chatId: string,
      messageIds: string[],
      quote: "deleted" | "drop" = "deleted",
    ): boolean => {
      setMessages(chatId, (data) => removeMessages(data, messageIds, quote));
      const remaining = flattenPages(
        queryClient.getQueryData<MessagePages>(chatKeys.messages(chatId)),
      );
      const chat = queryClient
        .getQueryData<IChat[]>(chatKeys.list)
        ?.find((c) => c._id === chatId);
      const previewGone =
        !!chat?.lastMessage && messageIds.includes(chat.lastMessage._id);
      if (!previewGone) return false;
      const replacement = remaining.at(-1) ?? null;
      setList((list) =>
        applyRemovedPreview(list, chatId, messageIds, replacement),
      );
      // Without a loaded conversation, only the server knows what comes before
      return replacement === null;
    },
    clearChat: (chatId: string, at: string) => {
      setMessages(chatId, (data) => clearBefore(data, at));
      setList((list) => applyClearedChat(list, chatId, at));
    },
    /** Stores a confirmed message in the conversation and the chat list. */
    addMessage: (
      message: INewMessage,
      opts: { currentUserId: string; viewing: boolean },
    ): { knownChat: boolean } => {
      setMessages(message.chat, (data) => addMessage(data, message));
      let knownChat = true;
      setList(
        (list) => {
          const next = applyNewMessage(list, message, opts);
          if (next === undefined) {
            knownChat = false;
            return list;
          }
          return next;
        },
        (list) =>
          applyNewMessage(list, message, { ...opts, reapplying: true }) ?? list,
      );
      return { knownChat };
    },
  };
}

// ─── Removing messages (M14) ──────────────────────────────────────────────────

/**
 * Takes messages out of a loaded conversation: deleted for you ("deleted": replies
 * quote them as deleted) or expired ("drop": replies lose the quote, as the server
 * now sends them).
 */
export function removeMessages(
  data: MessagePages | undefined,
  messageIds: string[],
  quote: "deleted" | "drop" = "deleted",
): MessagePages | undefined {
  if (!data || messageIds.length === 0) return data;
  const gone = new Set(messageIds);
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages
        .filter((m) => !gone.has(m._id))
        .map((m) =>
          m.replyTo && gone.has(m.replyTo._id)
            ? {
                ...m,
                replyTo:
                  quote === "drop"
                    ? null
                    : { ...m.replyTo, isDeleted: true, content: "", encrypted: undefined },
              }
            : m,
        ),
    })),
  };
}

/** Everything sent before `at` goes: you cleared the chat. */
export function clearBefore(
  data: MessagePages | undefined,
  at: string,
): MessagePages | undefined {
  if (!data) return data;
  const cutoff = time(at);
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages.filter((m) => time(m.createdAt) >= cutoff),
      total: 0,
    })),
  };
}

/** Ids of messages whose disappearing timer has run out. */
export function expiredIn(
  data: MessagePages | undefined,
  now = Date.now(),
): string[] {
  if (!data) return [];
  return data.pages.flatMap((p) =>
    p.messages
      .filter((m) => m.expiresAt && time(m.expiresAt) <= now)
      .map((m) => m._id),
  );
}

/**
 * A chat's preview was among the removed messages: it becomes `replacement` (the
 * newest one you still have) or nothing. Returns whether the list needs a refetch
 * to find the right one.
 */
export function applyRemovedPreview(
  list: IChat[] | undefined,
  chatId: string,
  messageIds: string[],
  replacement: IMessage | null,
): IChat[] | undefined {
  const gone = new Set(messageIds);
  return list?.map((chat) =>
    chat._id === chatId && chat.lastMessage && gone.has(chat.lastMessage._id)
      ? { ...chat, lastMessage: replacement }
      : chat,
  );
}

/** You cleared the chat: no preview, nothing unread. */
export function applyClearedChat(
  list: IChat[] | undefined,
  chatId: string,
  at: string,
): IChat[] | undefined {
  return list?.map((chat) =>
    chat._id === chatId
      ? {
          ...chat,
          unreadCount: 0,
          lastMessage:
            chat.lastMessage && time(chat.lastMessage.createdAt) < time(at)
              ? null
              : chat.lastMessage,
        }
      : chat,
  );
}

/** The timer changed: the header and menu show the new one. */
export function applyTimer(
  list: IChat[] | undefined,
  chatId: string,
  seconds: number,
): IChat[] | undefined {
  return list?.map((chat) =>
    chat._id === chatId ? { ...chat, disappearAfter: seconds } : chat,
  );
}
