import type { Server, Socket } from "socket.io";
import { sendMessageService, deleteMessageService } from "../../services/message.service.ts";
import { toggleReactionService } from "../../services/reaction.service.ts";
import { markAsReadService } from "../../services/message.service.ts";
import { isChatMember } from "../../repositories/chat.repository.ts";
import { toMessageDTO, toReactionDTOs } from "../../utils/serializers.ts";
import { logger } from "../../utils/logger.ts";
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  InterServerEvents,
  SocketData,
} from "../../types/index.ts";

type IoType = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
type SocketType = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

export const registerChatHandlers = (io: IoType, socket: SocketType): void => {
  const userId = socket.data.userId;

  // ─── Join a chat room ─────────────────────────────────────────────────────
  // Client emits this after opening a chat to subscribe to its messages
  socket.on("chat:join", async (chatId, ack) => {
    const reply = typeof ack === "function" ? ack : () => undefined;
    try {
      const isMember = await isChatMember(chatId, userId);
      if (!isMember) {
        socket.emit("error", { message: "You are not a member of this chat" });
        reply({ ok: false });
        return;
      }
      await socket.join(chatId);
      logger.debug(`User ${userId} joined room ${chatId}`);
      reply({ ok: true });
    } catch (error) {
      logger.error({ error }, "chat:join error");
      socket.emit("error", { message: "Failed to join chat" });
      reply({ ok: false });
    }
  });

  // ─── Leave a chat room ────────────────────────────────────────────────────
  socket.on("chat:leave", async (chatId) => {
    await socket.leave(chatId);
    logger.debug(`User ${userId} left room ${chatId}`);
  });

  // ─── Send a message ───────────────────────────────────────────────────────
  socket.on("message:send", async ({ chatId, content, type = "text", replyTo }) => {
    try {
      const message = await sendMessageService({
        chatId,
        senderId: userId,
        content,
        type,
        replyTo,
      });

      // Emit to everyone in the chat room (including sender for confirmation)
      io.to(chatId).emit("message:new", toMessageDTO(message));
    } catch (error) {
      logger.error({ error }, "message:send error");
      socket.emit("error", {
        message: error instanceof Error ? error.message : "Failed to send message",
      });
    }
  });

  // ─── Delete a message ─────────────────────────────────────────────────────
  socket.on("message:delete", async ({ messageId }) => {
    try {
      const deleted = await deleteMessageService(messageId, userId);
      // Use the message's real chat, not the one the client claimed
      const chatId = deleted.chat.toString();

      // Notify all chat members about the deletion
      io.to(chatId).emit("message:deleted", { messageId, chatId });
    } catch (error) {
      logger.error({ error }, "message:delete error");
      socket.emit("error", {
        message: error instanceof Error ? error.message : "Failed to delete message",
      });
    }
  });

  // ─── Read receipts ────────────────────────────────────────────────────────
  // When a user opens a chat or a message arrives while it's open, the client
  // emits this event. We mark unread messages and tell the room exactly which
  // ones changed so other participants' UIs can update their "seen" state.
  socket.on("message:read", async ({ chatId }) => {
    try {
      const isMember = await isChatMember(chatId, userId);
      if (!isMember) return;

      const messageIds = await markAsReadService(chatId, userId);
      if (messageIds.length === 0) return;

      // Broadcast to the room, excluding the reader's own socket
      socket.to(chatId).emit("message:read", {
        chatId,
        userId,
        messageIds,
        readAt: new Date(),
      });
    } catch (error) {
      logger.error({ error }, "message:read error");
    }
  });

  // ─── Reactions via socket ─────────────────────────────────────────────────
  // Complementing the REST endpoint — clients can react in real time
  socket.on("message:react", async ({ messageId, chatId, emoji }) => {
    try {
      const { reactions } = await toggleReactionService({
        messageId,
        userId,
        emoji,
      });

      // Broadcast updated reactions to all chat members
      io.to(chatId).emit("message:reaction", {
        messageId,
        chatId,
        reactions: toReactionDTOs(reactions),
      });
    } catch (error) {
      logger.error({ error }, "message:react error");
      socket.emit("error", {
        message: error instanceof Error ? error.message : "Failed to update reaction",
      });
    }
  });

  // ─── Typing indicators ────────────────────────────────────────────────────
  socket.on("typing:start", ({ chatId }) => {
    // Broadcast to everyone else in the room
    socket.to(chatId).emit("typing:start", {
      chatId,
      userId,
      name: socket.data.name,
    });
  });

  socket.on("typing:stop", ({ chatId }) => {
    socket.to(chatId).emit("typing:stop", { chatId, userId });
  });
};
