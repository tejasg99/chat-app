import type { Server, Socket } from "socket.io";
import { verifyAccessToken } from "../../utils/token.ts";
import { isSessionActive } from "../../services/session.service.ts";
import { logger } from "../../utils/logger.ts";
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  InterServerEvents,
  SocketData,
} from "../../types/index.ts";

type IoType = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
type SocketType = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

// setTimeout can't take more than ~24.8 days
const MAX_TIMER_MS = 2_147_483_647;

/**
 * A socket is only as good as the access token it connected with. When that
 * token expires the socket is told (`auth:expired`) and dropped; the client
 * refreshes and reconnects. Clients that refresh early send the new token with
 * `auth:refresh`, which moves the deadline and keeps the socket open.
 */
export const registerAuthHandlers = (_io: IoType, socket: SocketType): void => {
  let timer: NodeJS.Timeout | undefined;

  const schedule = () => {
    clearTimeout(timer);
    const ms = Math.min(Math.max(socket.data.tokenExpiresAt - Date.now(), 0), MAX_TIMER_MS);
    timer = setTimeout(() => {
      logger.debug(`Socket ${socket.id} access token expired, disconnecting`);
      socket.emit("auth:expired");
      socket.disconnect(true);
    }, ms);
  };

  socket.on("auth:refresh", async (token, ack) => {
    try {
      if (typeof token !== "string") throw new Error("bad token");
      const payload = verifyAccessToken(token);
      // A socket can't be moved to another user or session
      if (payload.userId !== socket.data.userId || payload.sid !== socket.data.sessionId) {
        throw new Error("token belongs to a different session");
      }
      if (!(await isSessionActive(payload.sid, payload.userId))) throw new Error("session ended");

      socket.data.tokenExpiresAt = payload.exp * 1000;
      schedule();
      ack?.({ ok: true });
    } catch {
      ack?.({ ok: false });
    }
  });

  socket.on("disconnect", () => clearTimeout(timer));
  schedule();
};
