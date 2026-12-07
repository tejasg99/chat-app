import { Types } from "mongoose";
import { ApiError } from "../utils/ApiError.ts";
import {
  createMessage,
  findMessageById,
  findMessageByClientId,
  findMessagesByChat,
  findNewestMessage,
  countMessagesByChat,
  softDeleteMessage,
} from "../repositories/message.repository.ts";
import {
  findChatMemberIds,
  isChatMember,
  updateChatLastMessage,
} from "../repositories/chat.repository.ts";
import { markDeliveredUpTo, markReadUpTo } from "../repositories/chatMemberState.repository.ts";
import { onlineAmong } from "./presence.service.ts";
import { toChat } from "../sockets/realtime.ts";
import { toMessageDTO } from "../utils/serializers.ts";
import type {
  IMessage,
  MessageDTO,
  ReceiptPayload,
  SendMessageInput,
  GetMessagesInput,
  PaginatedMessages,
} from "../types/index.ts";

const isDuplicateKey = (err: unknown): boolean => (err as { code?: number })?.code === 11000;

/** Returns the chat's member ids if `userId` is one of them, else throws 403. */
const requireMembership = async (chatId: string, userId: string): Promise<string[]> => {
  const members = Types.ObjectId.isValid(chatId) ? await findChatMemberIds(chatId) : null;
  if (!members || !members.includes(userId)) {
    throw new ApiError(403, "You are not a member of this chat");
  }
  return members;
};

// ─── Send a message ───────────────────────────────────────────────────────────
// Saves the message and delivers it live to every member's sockets (the
// sender's other tabs included). Used by the socket handler and REST routes.
//
// With a clientId, sending is idempotent: a retry of a send that already
// succeeded returns the saved message and broadcasts nothing new.

export const sendMessageService = async (input: SendMessageInput): Promise<MessageDTO> => {
  const { chatId, senderId, content, type = "text", replyTo, image, clientId } = input;

  const members = await requireMembership(chatId, senderId);

  if (clientId) {
    const existing = await findMessageByClientId(senderId, clientId);
    if (existing) return toMessageDTO(existing);
  }

  if (replyTo) {
    if (!Types.ObjectId.isValid(replyTo)) throw new ApiError(400, "Invalid reply target");
    const parent = await findMessageById(replyTo);
    if (!parent || parent.chat.toString() !== chatId) {
      throw new ApiError(400, "Invalid reply target");
    }
  }

  let message: IMessage;
  try {
    message = await createMessage({
      chat: chatId as unknown as never,
      sender: senderId as unknown as never,
      content,
      type,
      ...(replyTo && { replyTo: replyTo as unknown as never }),
      ...(type === "image" && image && { image }),
      ...(clientId && { clientId }),
      readBy: [senderId as unknown as never],
    });
  } catch (err) {
    // Two copies of the same send raced; the other one won
    if (clientId && isDuplicateKey(err)) {
      const existing = await findMessageByClientId(senderId, clientId);
      if (existing) return toMessageDTO(existing);
    }
    throw err;
  }

  const sentAt = message.createdAt;
  const recipients = members.filter((id) => id !== senderId);
  const [deliveredTo] = await Promise.all([
    onlineAmong(recipients),
    updateChatLastMessage(chatId, message._id.toString()),
    // Sending implies you've seen everything before it
    markReadUpTo(chatId, senderId, sentAt),
  ]);

  const dto = toMessageDTO(message);
  toChat(chatId).emit("message:new", { ...dto, deliveredTo });

  // Recipients with a device online have it now
  await markDeliveredUpTo(
    deliveredTo.map((userId) => ({ chatId, userId })),
    sentAt,
  );

  return dto;
};

// ─── Get cursor-paginated messages ────────────────────────────────────────────

export const getMessagesService = async (input: GetMessagesInput): Promise<PaginatedMessages> => {
  const { chatId, userId, cursor, limit = 30 } = input;

  const isMember = await isChatMember(chatId, userId);
  if (!isMember) throw new ApiError(403, "You are not a member of this chat");

  // Fetch one extra message beyond the limit to determine if more exist
  // without a separate count query on every paginated request
  const messages = await findMessagesByChat(chatId, limit + 1, cursor);

  const hasMore = messages.length > limit;

  // Trim the extra message we fetched for the hasMore check
  const trimmed = hasMore ? messages.slice(0, limit) : messages;

  // The next cursor is the _id of the oldest message in this batch
  // (last item since results are newest-first)
  const nextCursor =
    hasMore && trimmed.length > 0 ? trimmed[trimmed.length - 1]._id.toString() : null;

  // Total count is only fetched on the first load (no cursor)
  // to avoid an expensive countDocuments on every scroll
  const total = !cursor ? await countMessagesByChat(chatId) : 0;

  return {
    messages: trimmed.map(toMessageDTO),
    nextCursor,
    hasMore,
    total,
  };
};

// ─── Delete a message ─────────────────────────────────────────────────────────

export const deleteMessageService = async (
  messageId: string,
  userId: string,
): Promise<IMessage> => {
  if (!Types.ObjectId.isValid(messageId)) throw new ApiError(404, "Message not found");
  const message = await findMessageById(messageId);
  if (!message) throw new ApiError(404, "Message not found");

  if (message.sender.toString() !== userId) {
    throw new ApiError(403, "You can only delete your own messages");
  }

  if (message.isDeleted) {
    throw new ApiError(400, "Message is already deleted");
  }

  const deleted = await softDeleteMessage(messageId, userId);
  // Lost a race with another delete of the same message
  if (!deleted) throw new ApiError(400, "Message is already deleted");

  const chatId = deleted.chat.toString();
  toChat(chatId).emit("message:deleted", { messageId, chatId });
  return deleted;
};

// ─── Mark a chat as read ──────────────────────────────────────────────────────
// Moves the reader's read mark up to the newest message and tells the chat
// (other members for receipts, the reader's other tabs to clear the badge).
// Returns the receipt, or null when the chat has no messages.

export const markAsReadService = async (
  chatId: string,
  userId: string,
): Promise<ReceiptPayload | null> => {
  await requireMembership(chatId, userId);

  const newest = await findNewestMessage(chatId);
  if (!newest) return null;

  const state = await markReadUpTo(chatId, userId, newest.createdAt);
  const receipt: ReceiptPayload = {
    chatId,
    userId,
    at: (state.lastReadAt ?? newest.createdAt).toISOString(),
  };
  toChat(chatId).emit("chat:read", receipt);
  return receipt;
};

// ─── Delivery when a user comes online ───────────────────────────────────────
// Everything already sent in the user's chats has now reached a device.

export const markDeliveredOnConnectService = async (
  userId: string,
  chatIds: string[],
): Promise<void> => {
  if (chatIds.length === 0) return;
  const at = new Date();
  await markDeliveredUpTo(
    chatIds.map((chatId) => ({ chatId, userId })),
    at,
  );
  for (const chatId of chatIds) {
    toChat(chatId).emit("chat:delivered", { chatId, userId, at: at.toISOString() });
  }
};
