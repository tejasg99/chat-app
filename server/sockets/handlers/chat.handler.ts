import type { Server, Socket } from "socket.io";
import {
  sendMessageService,
  deleteMessageService,
  markAsReadService,
  editMessageService,
} from "../../services/message.service.ts";
import { toggleReactionService } from "../../services/reaction.service.ts";
import { editMessageSchema, sendMessageSchema } from "../../validations/chat.validation.ts";
import { toReactionDTOs } from "../../utils/serializers.ts";
import { chatRoom, toChat } from "../realtime.ts";
import { logger } from "../../utils/logger.ts";
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  InterServerEvents,
  SocketData,
} from "../../types/index.ts";

type IoType = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
type SocketType = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

/*
 * Chat rooms are joined on connect and kept in sync by the server when
 * membership changes (see sockets/realtime.ts), so clients never join or
 * leave rooms themselves. Being in a chat's room is also how these handlers
 * check membership for cheap events (typing, read), with no DB round trip.
 */
export const registerChatHandlers = (_io: IoType, socket: SocketType): void => {
  const userId = socket.data.userId;
  const inChat = (chatId: unknown): chatId is string =>
    typeof chatId === "string" && socket.rooms.has(chatRoom(chatId));

  // ─── Send a message ───────────────────────────────────────────────────────
  // The ack carries the saved message (or the error) so the client can swap
  // its pending copy for the real one. Delivery to the room happens in the
  // service. Resending with the same clientId is safe.
  socket.on("message:send", async (data, ack) => {
    const reply = typeof ack === "function" ? ack : undefined;
    try {
      const parsed = sendMessageSchema.safeParse(data ?? {});
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid message");
      if (typeof data.chatId !== "string") throw new Error("Invalid chat");

      const message = await sendMessageService({
        chatId: data.chatId,
        senderId: userId,
        content: parsed.data.content,
        type: "text",
        replyTo: parsed.data.replyTo,
        clientId: parsed.data.clientId,
      });
      reply?.({ ok: true, message });
    } catch (error) {
      const message = errorMessage(error, "Failed to send message");
      logger.debug({ error }, "message:send failed");
      if (reply) reply({ ok: false, error: message });
      else socket.emit("error", { message });
    }
  });

  // ─── Edit a message ───────────────────────────────────────────────────────
  // Acks with the edited message; the room gets message:updated.
  socket.on("message:edit", async (data, ack) => {
    const reply = typeof ack === "function" ? ack : undefined;
    try {
      const parsed = editMessageSchema.safeParse(data ?? {});
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid message");
      if (typeof data?.messageId !== "string") throw new Error("Message not found");
      const message = await editMessageService(data.messageId, userId, parsed.data.content);
      reply?.({ ok: true, message });
    } catch (error) {
      const message = errorMessage(error, "Failed to edit message");
      logger.debug({ error }, "message:edit failed");
      if (reply) reply({ ok: false, error: message });
      else socket.emit("error", { message });
    }
  });

  // ─── Delete a message ─────────────────────────────────────────────────────
  socket.on("message:delete", async ({ messageId } = {} as never) => {
    try {
      await deleteMessageService(messageId, userId);
    } catch (error) {
      logger.debug({ error }, "message:delete failed");
      socket.emit("error", { message: errorMessage(error, "Failed to delete message") });
    }
  });

  // ─── Read receipts ────────────────────────────────────────────────────────
  // Sent when the user views a chat (on open, and as messages arrive while
  // it's in view). Moves their read mark and tells the room.
  socket.on("message:read", async ({ chatId } = {} as never) => {
    if (!inChat(chatId)) return;
    try {
      await markAsReadService(chatId, userId);
    } catch (error) {
      logger.error({ error }, "message:read error");
    }
  });

  // ─── Reactions via socket ─────────────────────────────────────────────────
  socket.on("message:react", async ({ messageId, emoji } = {} as never) => {
    try {
      const { message, reactions } = await toggleReactionService({ messageId, userId, emoji });
      // The message's real chat, not whatever the client claimed
      const chatId = message.chat.toString();
      toChat(chatId).emit("message:reaction", {
        messageId: message._id.toString(),
        chatId,
        reactions: toReactionDTOs(reactions),
      });
    } catch (error) {
      logger.debug({ error }, "message:react failed");
      socket.emit("error", { message: errorMessage(error, "Failed to update reaction") });
    }
  });

  // ─── Typing indicators ────────────────────────────────────────────────────
  socket.on("typing:start", ({ chatId } = {} as never) => {
    if (!inChat(chatId)) return;
    socket.to(chatRoom(chatId)).emit("typing:start", { chatId, userId, name: socket.data.name });
  });

  socket.on("typing:stop", ({ chatId } = {} as never) => {
    if (!inChat(chatId)) return;
    socket.to(chatRoom(chatId)).emit("typing:stop", { chatId, userId });
  });
};
