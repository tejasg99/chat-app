import type { Server, Socket } from "socket.io";
import {
  sendMessageService,
  deleteMessageService,
  markAsReadService,
  editMessageService,
  typingAudience,
} from "../../services/message.service.ts";
import { toggleReactionService } from "../../services/reaction.service.ts";
import { chatRoom, toUsers } from "../realtime.ts";
import { guardEvent, ackOf, clientError, errorCode } from "../guard.ts";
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
 * turn away events for chats the user isn't in with no DB round trip.
 *
 * Every event is rate limited per user and validated (sockets/guard.ts)
 * before anything else happens.
 */
export const registerChatHandlers = (_io: IoType, socket: SocketType): void => {
  const userId = socket.data.userId;
  const inChat = (chatId: string): boolean => socket.rooms.has(chatRoom(chatId));

  /** Reports a failure through the ack if there is one, else as an `error` event. */
  const fail = (reply: ((res: MessageAck) => void) | undefined, message: string, code?: string) => {
    if (reply) reply({ ok: false, error: message, ...(code && { code }) });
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
        content: data.content ?? "",
        encrypted: data.encrypted,
        epoch: data.epoch,
        // Text, or encrypted: the schema refuses anything else (S2)
        type: "text",
        replyTo: data.replyTo,
        clientId: data.clientId,
      });
      reply?.({ ok: true, message });
    } catch (error) {
      fail(reply, clientError("message:send", error), errorCode(error));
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
      const message = await editMessageService(guard.data.messageId, userId, guard.data);
      reply?.({ ok: true, message });
    } catch (error) {
      fail(reply, clientError("message:edit", error), errorCode(error));
    }
  });

  // ─── Delete a message ─────────────────────────────────────────────────────
  socket.on("message:delete", async (payload: unknown) => {
    const guard = await guardEvent(socket, "message:delete", payload);
    if (!guard.ok) return fail(undefined, guard.error);
    try {
      await deleteMessageService(guard.data.messageId, userId, guard.data.scope);
    } catch (error) {
      fail(undefined, clientError("message:delete", error));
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
      await toggleReactionService({
        messageId: guard.data.messageId,
        userId,
        emoji: guard.data.emoji,
      });
    } catch (error) {
      fail(undefined, clientError("message:react", error));
    }
  });

  // ─── Typing indicators ────────────────────────────────────────────────────
  // Dropped quietly when malformed, over the limit or not a member. Goes only to
  // members who may see it: settings and blocks are read each time, so a change
  // holds from the next keystroke.
  const sendTyping = async (chatId: string, event: "typing:start" | "typing:stop") => {
    try {
      const to = toUsers(await typingAudience(chatId, userId));
      if (event === "typing:start") to.emit(event, { chatId, userId, name: socket.data.name });
      else to.emit(event, { chatId, userId });
    } catch (error) {
      logger.error({ error }, `${event} error`);
    }
  };

  socket.on("typing:start", async (payload: unknown) => {
    const guard = await guardEvent(socket, "typing:start", payload);
    if (!guard.ok || !inChat(guard.data.chatId)) return;
    await sendTyping(guard.data.chatId, "typing:start");
  });

  socket.on("typing:stop", async (payload: unknown) => {
    const guard = await guardEvent(socket, "typing:stop", payload);
    if (!guard.ok || !inChat(guard.data.chatId)) return;
    await sendTyping(guard.data.chatId, "typing:stop");
  });
};
