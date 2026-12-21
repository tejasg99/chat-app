import type { Server, Socket } from "socket.io";
import {
  onlineContacts,
  userSocketConnected,
  userSocketDisconnected,
} from "../../services/presence.service.ts";
import { markDeliveredOnConnectService } from "../../services/message.service.ts";
import { recheckAccess } from "../access.ts";
import { logger } from "../../utils/logger.ts";
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  InterServerEvents,
  SocketData,
} from "../../types/index.ts";

type IoType = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
type SocketType = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

export const registerPresenceHandlers = (_io: IoType, socket: SocketType): void => {
  const { userId } = socket.data;

  const connected = (async () => {
    try {
      if (!(await recheckAccess(socket))) return void socket.disconnect(true);
    } catch (error) {
      // Can't tell what they may see: drop the socket, and the client connects again
      logger.error({ error }, `Checking chat access failed for ${userId}`);
      return void socket.disconnect(true);
    }
    try {
      const firstSocket = await userSocketConnected(userId, socket.id);
      socket.emit("presence:snapshot", { online: await onlineContacts(userId) });
      // Coming online receives everything sent while the user had no devices up
      if (firstSocket) await markDeliveredOnConnectService(userId, socket.data.chatIds);
    } catch (error) {
      logger.error({ error }, `Presence setup failed for ${userId}`);
    }
  })();

  socket.on("disconnect", async () => {
    // Never uncount a socket before it was counted
    await connected;
    try {
      await userSocketDisconnected(userId, socket.id);
    } catch (error) {
      logger.error({ error }, `Presence teardown failed for ${userId}`);
    }
    logger.info(`Socket disconnected: ${socket.id} | User: ${userId}`);
  });
};
