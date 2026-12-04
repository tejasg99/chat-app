import { Types } from "mongoose";
import { ApiError } from "../utils/ApiError.ts";
import {
  createMessage,
  findMessageById,
  findMessagesByChat,
  countMessagesByChat,
  softDeleteMessage,
  markMessagesAsRead,
} from "../repositories/message.repository.ts";
import { isChatMember, updateChatLastMessage } from "../repositories/chat.repository.ts";
import { toMessageDTO } from "../utils/serializers.ts";
import type {
  IMessage,
  SendMessageInput,
  GetMessagesInput,
  PaginatedMessages,
} from "../types/index.ts";

// ─── Send a message ───────────────────────────────────────────────────────────

export const sendMessageService = async (input: SendMessageInput): Promise<IMessage> => {
  const { chatId, senderId, content, type = "text", replyTo, image } = input;

  const isMember = await isChatMember(chatId, senderId);
  if (!isMember) {
    throw new ApiError(403, "You are not a member of this chat");
  }

  if (replyTo) {
    if (!Types.ObjectId.isValid(replyTo)) throw new ApiError(400, "Invalid reply target");
    const parent = await findMessageById(replyTo);
    if (!parent || parent.chat.toString() !== chatId) {
      throw new ApiError(400, "Invalid reply target");
    }
  }

  const message = await createMessage({
    chat: chatId as unknown as never,
    sender: senderId as unknown as never,
    content,
    type,
    ...(replyTo && { replyTo: replyTo as unknown as never }),
    ...(type === "image" && image && { image }),
    readBy: [senderId as unknown as never],
  });

  await updateChatLastMessage(chatId, message._id.toString());

  return message;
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
  return deleted;
};

// ─── Mark messages as read ────────────────────────────────────────────────────
// Returns the ids of the messages that were newly marked read.

export const markAsReadService = async (chatId: string, userId: string): Promise<string[]> => {
  const isMember = await isChatMember(chatId, userId);
  if (!isMember) throw new ApiError(403, "You are not a member of this chat");

  return markMessagesAsRead(chatId, userId);
};
