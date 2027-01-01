import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";
import {
  createMessage,
  findMessageById,
  findMessageByClientId,
  findMessagesByChat,
  findNewestMessage,
  countMessagesByChat,
  softDeleteMessage,
  editMessageContent,
  editEncryptedMessage,
  populateMessage,
  findMessagesForDeletion,
  hideMessagesFor,
} from "../repositories/message.repository.ts";
import {
  countRequestMessage,
  findChatByIdWithMembers,
  uncountRequestMessage,
  updateChatLastMessage,
} from "../repositories/chat.repository.ts";
import { assertCanMessage } from "./block.service.ts";
import {
  emitToEach,
  historyStartOf,
  loadAudience,
  loadAudiences,
  personIn,
  reachable,
  viewOf,
  whoCanSee,
  type ChatAudience,
} from "./audience.service.ts";
import { chatDTOFor } from "./chatView.service.ts";
import { enqueuePhotoDeletion, queuePhotoDeletion } from "./photoDeletion.service.ts";
import { changedMeanwhile } from "./roster.service.ts";
import {
  markDeliveredUpTo,
  markReadUpTo,
  unhideChat,
} from "../repositories/chatMemberState.repository.ts";
import { onlineAmong } from "./presence.service.ts";
import { toUsers } from "../sockets/realtime.ts";
import { MAX_REQUEST_MESSAGES, toMessageDTO } from "../utils/serializers.ts";
import { canSeeDelivery, canSeeReads, canSeeTyping } from "../utils/privacy.ts";
import { isBeforeHistory, viewStart } from "../utils/serializers.ts";
import { expiryFor, timerLabel } from "../utils/timer.ts";
import { readableContent } from "../utils/messageBox.ts";
import type {
  DeleteScope,
  EncryptedBody,
  IMessage,
  ISystemInfo,
  MessageDTO,
  SystemEvent,
  ReceiptPayload,
  SendMessageInput,
  GetMessagesInput,
  PaginatedMessages,
} from "../types/index.ts";

const isDuplicateKey = (err: unknown): boolean => (err as { code?: number })?.code === 11000;

/** Returns the chat's audience if `userId` is a member, else throws 403. */
export const requireAccess = async (chatId: string, userId: string): Promise<ChatAudience> => {
  const audience = isObjectId(chatId) ? await loadAudience(chatId) : null;
  if (!audience || !audience.members.includes(userId)) {
    throw new ApiError(403, "You are not a member of this chat");
  }
  return audience;
};

/**
 * Throws unless `userId` may post in the chat: members only, in direct chats not
 * if either side blocked the other, and not in a request they haven't accepted.
 * Guards sending, editing and reacting.
 */
export const requireCanPost = async (chatId: string, userId: string): Promise<ChatAudience> => {
  const audience = await requireAccess(chatId, userId);
  if (audience.type === "direct") {
    const other = audience.members.find((id) => id !== userId);
    if (other) assertCanMessage(audience.people.get(userId), audience.people.get(other));
  }
  if (audience.request?.to === userId) {
    throw new ApiError(403, "Accept this request before you reply");
  }
  return audience;
};

const requestLimitError = () =>
  new ApiError(403, `You can send ${MAX_REQUEST_MESSAGES} messages until they accept your request`);

/** Before a photo is read: the same, and there's a message left if it's a request. */
export const requireCanSend = async (chatId: string, userId: string): Promise<void> => {
  const { request } = await requireCanPost(chatId, userId);
  if (request && request.count >= MAX_REQUEST_MESSAGES) throw requestLimitError();
};

/**
 * Counts a message towards a pending request. Returns how many that makes, or null
 * when the chat isn't (or is no longer) a request.
 */
const spendRequestMessage = async (
  { chatId, request }: ChatAudience,
  senderId: string,
): Promise<number | null> => {
  if (!request) return null;
  const count = await countRequestMessage(chatId, senderId, MAX_REQUEST_MESSAGES);
  if (count !== null) return count;
  // Either the limit, or they accepted since we looked
  if ((await loadAudience(chatId))?.request) throw requestLimitError();
  return null;
};

/**
 * An encrypted chat takes only encrypted messages, and other chats none: a client that
 * doesn't know can't slip readable text into a chat people believe is private (M15).
 */
const requireRightMode = (audience: ChatAudience, encrypted: boolean, epoch?: number): void => {
  if (audience.encrypted && !encrypted) {
    throw new ApiError(409, "This chat is encrypted. Reload the app to write here", [
      "encryption_required",
    ]);
  }
  if (!audience.encrypted && encrypted) {
    throw new ApiError(409, "This chat isn't encrypted", ["not_encrypted"]);
  }
  if (!encrypted || audience.type !== "group") return;
  if (epoch === undefined) {
    throw new ApiError(409, "This group is encrypted. Reload the app to write here", [
      "encryption_required",
    ]);
  }
  if (audience.epoch === 0) {
    throw new ApiError(409, "This group isn't set up yet. An admin has to open it first");
  }
  // Encrypted for people who may have been removed since. Never the other way round: a
  // newer list than the chat knows of only means its update is still on the way
  if (epoch < audience.epoch) throw changedMeanwhile();
};

// ─── Send a message ───────────────────────────────────────────────────────────
// Saves the message and delivers it live to every member's sockets (the
// sender's other tabs included). Used by the socket handler and REST routes.
//
// With a clientId, sending is idempotent: a retry of a send that already
// succeeded returns the saved message and broadcasts nothing new.

export const sendMessageService = async (input: SendMessageInput): Promise<MessageDTO> => {
  const { chatId, senderId, content, replyTo, image, clientId, encrypted, epoch } = input;
  const type = encrypted ? "encrypted" : (input.type ?? "text");

  const audience = await requireCanPost(chatId, senderId);
  requireRightMode(audience, !!encrypted, epoch);
  const ownView = viewOf(audience, senderId);

  if (clientId) {
    const existing = await findMessageByClientId(senderId, clientId);
    if (existing) return toMessageDTO(existing, ownView);
  }

  if (replyTo) {
    if (!isObjectId(replyTo)) throw new ApiError(400, "Invalid reply target");
    const parent = await findMessageById(replyTo);
    if (
      !parent ||
      parent.chat.toString() !== chatId ||
      !whoCanSee(audience, parent.createdAt).includes(senderId)
    ) {
      throw new ApiError(400, "Invalid reply target");
    }
  }

  const requestCount = await spendRequestMessage(audience, senderId);

  let message: IMessage;
  // Under a timer, each message carries the time it goes (M14)
  const expiresAt = expiryFor(audience.disappearAfter, new Date());
  try {
    message = await createMessage({
      chat: chatId as unknown as never,
      sender: senderId as unknown as never,
      content,
      type,
      ...(replyTo && { replyTo: replyTo as unknown as never }),
      ...((type === "image" || encrypted) && image && { image }),
      ...(encrypted && { encrypted }),
      ...(clientId && { clientId }),
      ...(expiresAt && { expiresAt }),
      readBy: [senderId as unknown as never],
    });
  } catch (err) {
    if (requestCount !== null) await uncountRequestMessage(chatId);
    // Two copies of the same send raced; the other one won
    if (clientId && isDuplicateKey(err)) {
      const existing = await findMessageByClientId(senderId, clientId);
      if (existing) return toMessageDTO(existing, ownView);
    }
    throw err;
  }

  const sentAt = message.createdAt;
  const isRequest = requestCount !== null;
  // A chat someone deleted comes back with this message, without the old history.
  // Their client hears of a message in a chat it doesn't have and fetches the list.
  await unhideChat(chatId);
  const recipients = reachable(audience).filter((id) => id !== senderId);
  const [online] = await Promise.all([
    // Nobody hears whether a request arrived
    isRequest ? [] : onlineAmong(recipients),
    updateChatLastMessage(chatId, message._id.toString()),
    // Sending implies you've seen everything before it
    markReadUpTo(chatId, senderId, sentAt),
  ]);

  const sender = personIn(audience, senderId);
  const deliveredTo = online.filter((id) => canSeeDelivery(sender, personIn(audience, id)));

  // The first message of a request is also the first they hear of the chat
  const introduced = requestCount === 1;
  if (introduced) {
    const chat = await findChatByIdWithMembers(chatId);
    for (const id of recipients) toUsers([id]).emit("chat:new", await chatDTOFor(id, chat!));
  }
  emitToEach(
    introduced ? [senderId] : [senderId, ...recipients],
    (id) => ({
      ...toMessageDTO(message, viewOf(audience, id)),
      deliveredTo: id === senderId ? deliveredTo : [],
      ...(isRequest && id !== senderId && { request: true as const }),
    }),
    (to, payload) => to.emit("message:new", payload),
  );

  // Recipients with a device online have it now
  await markDeliveredUpTo(
    online.map((userId) => ({ chatId, userId })),
    sentAt,
  );

  return toMessageDTO(message, ownView);
};

// ─── System messages ──────────────────────────────────────────────────────────
// Group changes appear in the conversation. The client renders them from
// `system` (so it can say "You"); `content` is a plain-text fallback.

export interface SystemPerson {
  id: string;
  name: string;
}

const listNames = (names: string[]): string =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export const describeSystemEvent = (
  event: SystemEvent,
  actor: string,
  targets: string[],
  value?: string,
): string => {
  const who = listNames(targets);
  switch (event) {
    case "group_created":
      // An encrypted group's name isn't known here
      return value ? `${actor} created the group "${value}"` : `${actor} created the group`;
    case "member_added":
      return `${actor} added ${who}`;
    case "member_joined":
      return `${actor} joined`;
    case "member_left":
      return `${actor} left`;
    case "member_removed":
      return `${actor} removed ${who}`;
    case "group_renamed":
      return value ? `${actor} renamed the group to "${value}"` : `${actor} renamed the group`;
    case "group_avatar_changed":
      return `${actor} changed the group photo`;
    case "admin_promoted":
      return `${actor} made ${who} an admin`;
    case "admin_demoted":
      return targets.length === 1 && targets[0] === actor
        ? `${actor} is no longer an admin`
        : `${actor} removed ${who} as admin`;
    case "admin_assigned":
      return `${actor} is now an admin`;
    case "random_match":
      return `${actor} and ${who} were matched at random`;
    case "timer_changed":
      return value && value !== "0"
        ? `${actor} set messages to disappear after ${timerLabel(Number(value))}`
        : `${actor} turned off disappearing messages`;
    case "encryption_on":
      return `${actor} turned on encryption. New messages can only be read by the people here`;
    case "keys_changed":
      return `${actor}'s security number changed`;
  }
};

/**
 * Posts a system message to the chat and delivers it like any other message, unless
 * `silent`: then the chat is about to be announced, and this is already in it.
 */
export const postSystemMessage = async (
  chatId: string,
  event: SystemEvent,
  actor: SystemPerson,
  targets: SystemPerson[] = [],
  value?: string,
  { silent = false }: { silent?: boolean } = {},
): Promise<void> => {
  const system: ISystemInfo = {
    event,
    actor: { user: actor.id as unknown as never, name: actor.name },
    targets: targets.map((t) => ({ user: t.id as unknown as never, name: t.name })),
    ...(value !== undefined && { value }),
  };
  const message = await createMessage({
    chat: chatId as unknown as never,
    sender: actor.id as unknown as never,
    content: describeSystemEvent(
      event,
      actor.name,
      targets.map((t) => t.name),
      value,
    ),
    type: "system",
    system,
  });
  await updateChatLastMessage(chatId, message._id.toString());
  await unhideChat(chatId);

  if (silent) return;
  const audience = await loadAudience(chatId);
  if (!audience) return;
  emitToEach(
    reachable(audience),
    (id) => ({ ...toMessageDTO(message, viewOf(audience, id)), deliveredTo: [] }),
    (to, payload) => to.emit("message:new", payload),
  );
};

// ─── Edit a message ───────────────────────────────────────────────────────────
// Only the sender, only text messages, not once deleted. Everyone in the chat
// gets the new text (and the "edited" mark) through message:updated.

export const editMessageService = async (
  messageId: string,
  userId: string,
  {
    content = "",
    encrypted,
    epoch,
  }: { content?: string; encrypted?: EncryptedBody; epoch?: number },
): Promise<MessageDTO> => {
  if (!isObjectId(messageId)) throw new ApiError(404, "Message not found");
  const message = await findMessageById(messageId);
  if (!message) throw new ApiError(404, "Message not found");
  if (message.sender.toString() !== userId) {
    throw new ApiError(403, "You can only edit your own messages");
  }
  if (message.isDeleted) throw new ApiError(400, "Deleted messages can't be edited");
  const isText = message.type === "text" || (message.type === "encrypted" && !message.image);
  if (!isText) throw new ApiError(400, "Only text messages can be edited");

  const audience = await requireCanPost(message.chat.toString(), userId);
  requireRightMode(audience, !!encrypted, epoch);
  // Its old text has been here in the open; an encrypted edit would only look private
  if (encrypted && message.type === "text") {
    throw new ApiError(400, "Messages from before encryption can't be edited");
  }

  // Nothing changed: no "edited" mark, no broadcast
  if (!encrypted && readableContent(message) === content) {
    return toMessageDTO(await populateMessage(message), viewOf(audience, userId));
  }

  const edited = encrypted
    ? await editEncryptedMessage(messageId, userId, encrypted)
    : await editMessageContent(messageId, userId, content);
  if (!edited) throw new ApiError(400, "This message can no longer be edited");

  // Not to anyone who deleted it for themselves: the new text isn't theirs to get
  const hiddenFor = new Set((message.hiddenFor ?? []).map(String));
  emitToEach(
    whoCanSee(audience, edited.createdAt).filter((id) => !hiddenFor.has(id)),
    (id) => toMessageDTO(edited, viewOf(audience, id)),
    (to, payload) => to.emit("message:updated", payload),
  );
  return toMessageDTO(edited, viewOf(audience, userId));
};

// ─── Get cursor-paginated messages ────────────────────────────────────────────

export const getMessagesService = async (input: GetMessagesInput): Promise<PaginatedMessages> => {
  const { chatId, userId, cursor, limit = 30 } = input;

  const view = viewOf(await requireAccess(chatId, userId), userId);
  const since = viewStart(view);

  // Fetch one extra message beyond the limit to determine if more exist
  // without a separate count query on every paginated request
  const messages = await findMessagesByChat(chatId, limit + 1, cursor, since, userId);

  const hasMore = messages.length > limit;

  // Trim the extra message we fetched for the hasMore check
  const trimmed = hasMore ? messages.slice(0, limit) : messages;

  // The next cursor is the _id of the oldest message in this batch
  // (last item since results are newest-first)
  const nextCursor =
    hasMore && trimmed.length > 0 ? trimmed[trimmed.length - 1]._id.toString() : null;

  // Total count is only fetched on the first load (no cursor)
  // to avoid an expensive countDocuments on every scroll
  const total = !cursor ? await countMessagesByChat(chatId, since, userId) : 0;

  return {
    messages: trimmed.map((m) => toMessageDTO(m, view)),
    nextCursor,
    hasMore,
    total,
  };
};

// ─── Delete messages ──────────────────────────────────────────────────────────
// "everyone": the text and photo are wiped for the whole chat, and a "Message
// deleted" note stays. Senders can always do it to their own messages, and group
// admins to anyone's ("Removed by an admin"). The photo file goes through the
// deletion queue (services/photoDeletion.service.ts).
// "me": the messages are hidden from this person only, on all their devices.

/** Most messages one request can delete */
export const MAX_DELETE_BATCH = 100;

export interface DeleteResult {
  chatId: string;
  /** The messages now deleted (or hidden) */
  messageIds: string[];
}

export const deleteMessagesService = async (
  userId: string,
  messageIds: string[],
  scope: DeleteScope,
  { strict = false }: { strict?: boolean } = {},
): Promise<DeleteResult> => {
  const ids = [...new Set(messageIds)].filter(isObjectId);
  if (ids.length === 0 || ids.length !== new Set(messageIds).size) {
    throw new ApiError(404, "Message not found");
  }
  const messages = await findMessagesForDeletion(ids);
  if (messages.length !== ids.length) throw new ApiError(404, "Message not found");
  const chatIds = new Set(messages.map((m) => m.chat.toString()));
  if (chatIds.size !== 1) throw new ApiError(400, "Pick messages from one chat at a time");
  const [chatId] = chatIds;

  let audience: ChatAudience;
  try {
    audience = await requireAccess(chatId, userId);
  } catch {
    // Someone outside the chat learns nothing about its messages
    throw new ApiError(404, "Message not found");
  }
  // Only what they can see: older history (or what they cleared) isn't theirs to touch
  const start = historyStartOf(audience, userId);
  if (messages.some((m) => isBeforeHistory(m.createdAt, start))) {
    throw new ApiError(404, "Message not found");
  }

  if (scope === "me") {
    const hidden = await hideMessagesFor(chatId, ids, userId);
    toUsers([userId]).emit("message:hidden", { chatId, messageIds: hidden });
    return { chatId, messageIds: hidden };
  }

  const isAdmin = audience.type === "group" && audience.admins.includes(userId);
  for (const m of messages) {
    if (m.type === "system") throw new ApiError(400, "Group notices can only be deleted for you");
    if (m.sender.toString() !== userId && !isAdmin) {
      throw new ApiError(403, "You can only delete your own messages");
    }
  }
  if (strict && messages.every((m) => m.isDeleted)) {
    throw new ApiError(400, "Message is already deleted");
  }

  // Before the messages stop pointing at their files (see enqueuePhotoDeletion)
  await enqueuePhotoDeletion(...messages.map((m) => m.image));
  const deleted: IMessage[] = [];
  for (const m of messages.filter((m) => !m.isDeleted)) {
    const byAdmin = m.sender.toString() !== userId;
    const done = await softDeleteMessage(m._id.toString(), byAdmin ? null : userId, { byAdmin });
    if (done) deleted.push({ ...done, image: m.image } as IMessage);
  }
  // Lost a race with another delete of the same message
  if (strict && deleted.length === 0) throw new ApiError(400, "Message is already deleted");

  for (const m of deleted) {
    const messageId = m._id.toString();
    toUsers(whoCanSee(audience, m.createdAt)).emit("message:deleted", {
      messageId,
      chatId,
      ...(m.removedByAdmin && { removedByAdmin: true as const }),
    });
  }
  await queuePhotoDeletion(...deleted.map((m) => m.image));
  return { chatId, messageIds: deleted.map((m) => m._id.toString()) };
};

/** One message. For "everyone", returns the tombstone (null for "me"). */
export const deleteMessageService = async (
  messageId: string,
  userId: string,
  scope: DeleteScope = "everyone",
): Promise<MessageDTO | null> => {
  const { chatId } = await deleteMessagesService(userId, [messageId], scope, { strict: true });
  if (scope === "me") return null;
  const audience = await loadAudience(chatId);
  const message = await findMessageById(messageId);
  return message && audience
    ? toMessageDTO(await populateMessage(message), viewOf(audience, userId))
    : null;
};

// ─── Mark a chat as read ──────────────────────────────────────────────────────
// Moves the reader's read mark up to the newest message. Tells the reader's other
// tabs (to clear the badge) and the members who may see what they've read.
// Returns the receipt, or null when the chat has no messages.

export const markAsReadService = async (
  chatId: string,
  userId: string,
): Promise<ReceiptPayload | null> => {
  const audience = await requireAccess(chatId, userId);

  const newest = await findNewestMessage(chatId);
  if (!newest) return null;

  const state = await markReadUpTo(chatId, userId, newest.createdAt);
  const receipt: ReceiptPayload = {
    chatId,
    userId,
    at: (state.lastReadAt ?? newest.createdAt).toISOString(),
  };
  const reader = personIn(audience, userId);
  const told = audience.members.filter(
    (id) => id === userId || (!audience.request && canSeeReads(personIn(audience, id), reader)),
  );
  toUsers(told).emit("chat:read", receipt);
  return receipt;
};

// ─── Delivery when a user comes online ───────────────────────────────────────
// Everything already sent in the user's chats has now reached a device.

export const markDeliveredOnConnectService = async (
  userId: string,
  chatIds: string[],
): Promise<void> => {
  // Requests wait until they're accepted (request.service.ts)
  const audiences = (await loadAudiences(chatIds)).filter((a) => !a.request);
  const at = new Date();
  await markDeliveredUpTo(
    audiences.map(({ chatId }) => ({ chatId, userId })),
    at,
  );
  for (const audience of audiences) {
    const { chatId, members } = audience;
    const receiver = personIn(audience, userId);
    toUsers(members.filter((id) => canSeeDelivery(personIn(audience, id), receiver))).emit(
      "chat:delivered",
      { chatId, userId, at: at.toISOString() },
    );
  }
};

// ─── Typing ───────────────────────────────────────────────────────────────────

/** The other members who may see that `userId` is typing in the chat. */
export const typingAudience = async (chatId: string, userId: string): Promise<string[]> => {
  const audience = await loadAudience(chatId);
  if (!audience?.members.includes(userId) || audience.request) return [];
  const typist = personIn(audience, userId);
  return audience.members.filter(
    (id) => id !== userId && canSeeTyping(personIn(audience, id), typist),
  );
};
