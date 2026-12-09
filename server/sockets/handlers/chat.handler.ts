import type { Server, Socket } from "socket.io";
import {
  sendMessageService,
  deleteMessageService,
  markAsReadService,
  editMessageService,
} from "../../services/message.service.ts";
import { toggleReactionService } from "../../services/reaction.service.ts";
import { toReactionDTOs } from "../../utils/serializers.ts";
import { chatRoom, toChat } from "../realtime.ts";
import { guardEvent, ackOf } from "../guard.ts";
import { logger } from "../../utils/logger.ts";
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  InterServerEvents,
  SocketData,
  MessageAck,
} from "../../types/index.ts";

type IoType = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
type SocketType = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

/**
 * Splits raw listener arguments into (payload, ack). A client can emit an
 * ack-only event (`emit("message:send", cb)`), so the payload may be missing
 * and the callback may sit in the first slot.
 */
const splitArgs = (args: unknown[]): { payload: unknown; ack: unknown } => {
  const last = args[args.length - 1];
  const ack = typeof last === "function" ? last : undefined;
  const payload = typeof args[0] === "function" ? undefined : args[0];
  return { payload, ack };
};

/*
 * Chat rooms are joined on connect and kept in sync by the server when
 * membership changes (see sockets/realtime.ts), so clients never join or
 * leave rooms themselves. Being in a chat's room is also how these handlers
 * check membership for cheap events (typing, read), with no DB round trip.
 *
 * Every event is rate limited per user and validated (sockets/guard.ts)
 * before anything else happens.
 */
export const registerChatHandlers = (_io: IoType, socket: SocketType): void => {
  const userId = socket.data.userId;
  const inChat = (chatId: string): boolean => socket.rooms.has(chatRoom(chatId));

  /** Reports a failure through the ack if there is one, else as an `error` event. */
  const fail = (reply: ((res: MessageAck) => void) | undefined, message: string) => {
    if (reply) reply({ ok: false, error: message });
    else socket.emit("error", { message });
  };

  // ─── Send a message ───────────────────────────────────────────────────────
  // The ack carries the saved message (or the error) so the client can swap
  // its pending copy for the real one. Delivery to the room happens in the
  // service. Resending with the same clientId is safe.
  socket.on("message:send", async (...args: unknown[]) => {
    const { payload, ack } = splitArgs(args);
    const reply = ackOf<MessageAck>(ack);
    const guard = await guardEvent(socket, "message:send", payload);
    if (!guard.ok) return fail(reply, guard.error);
    const data = guard.data;
    try {
      const message = await sendMessageService({
        chatId: data.chatId,
        senderId: userId,
        content: data.content,
        // Always text: the schema refuses anything else (S2)
        type: "text",
        replyTo: data.replyTo,
        clientId: data.clientId,
      });
      reply?.({ ok: true, message });
    } catch (error) {
      logger.debug({ error }, "message:send failed");
      fail(reply, errorMessage(error, "Failed to send message"));
    }
  });

  // ─── Edit a message ───────────────────────────────────────────────────────
  // Acks with the edited message; the room gets message:updated.
  socket.on("message:edit", async (...args: unknown[]) => {
    const { payload, ack } = splitArgs(args);
    const reply = ackOf<MessageAck>(ack);
    const guard = await guardEvent(socket, "message:edit", payload);
    if (!guard.ok) return fail(reply, guard.error);
    try {
      const message = await editMessageService(guard.data.messageId, userId, guard.data.content);
      reply?.({ ok: true, message });
    } catch (error) {
      logger.debug({ error }, "message:edit failed");
      fail(reply, errorMessage(error, "Failed to edit message"));
    }
  });

  // ─── Delete a message ─────────────────────────────────────────────────────
  socket.on("message:delete", async (payload: unknown) => {
    const guard = await guardEvent(socket, "message:delete", payload);
    if (!guard.ok) return fail(undefined, guard.error);
    try {
      await deleteMessageService(guard.data.messageId, userId);
    } catch (error) {
      logger.debug({ error }, "message:delete failed");
      fail(undefined, errorMessage(error, "Failed to delete message"));
    }
  });

  // ─── Read receipts ────────────────────────────────────────────────────────
  // Sent when the user views a chat (on open, and as messages arrive while
  // it's in view). Moves their read mark and tells the room. Over-limit or
  // malformed reads are dropped quietly: the next one catches up.
  socket.on("message:read", async (payload: unknown) => {
    const guard = await guardEvent(socket, "message:read", payload);
    if (!guard.ok || !inChat(guard.data.chatId)) return;
    try {
      await markAsReadService(guard.data.chatId, userId);
    } catch (error) {
      logger.error({ error }, "message:read error");
    }
  });

  // ─── Reactions via socket ─────────────────────────────────────────────────
  socket.on("message:react", async (payload: unknown) => {
    const guard = await guardEvent(socket, "message:react", payload);
    if (!guard.ok) return fail(undefined, guard.error);
    try {
      const { message, reactions } = await toggleReactionService({
        messageId: guard.data.messageId,
        userId,
        emoji: guard.data.emoji,
      });
      // The message's real chat, not whatever the client claimed
      const chatId = message.chat.toString();
      toChat(chatId).emit("message:reaction", {
        messageId: message._id.toString(),
        chatId,
        reactions: toReactionDTOs(reactions),
      });
    } catch (error) {
      logger.debug({ error }, "message:react failed");
      fail(undefined, errorMessage(error, "Failed to update reaction"));
    }
  });

  // ─── Typing indicators ────────────────────────────────────────────────────
  // Dropped quietly when malformed, over the limit or not a member.
  socket.on("typing:start", async (payload: unknown) => {
    const guard = await guardEvent(socket, "typing:start", payload);
    if (!guard.ok || !inChat(guard.data.chatId)) return;
    const { chatId } = guard.data;
    socket.to(chatRoom(chatId)).emit("typing:start", { chatId, userId, name: socket.data.name });
  });

  socket.on("typing:stop", async (payload: unknown) => {
    const guard = await guardEvent(socket, "typing:stop", payload);
    if (!guard.ok || !inChat(guard.data.chatId)) return;
    const { chatId } = guard.data;
    socket.to(chatRoom(chatId)).emit("typing:stop", { chatId, userId });
  });
};
