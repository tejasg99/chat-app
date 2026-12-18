import type { Server, Socket } from "socket.io";
import { cancelMatchService, findMatchService } from "../../services/match.service.ts";
import { guardEvent, ackOf } from "../guard.ts";
import { logger } from "../../utils/logger.ts";
import { findUserById } from "../../repositories/auth.repository.ts";
import { UNVERIFIED_EMAIL_MESSAGE } from "../../middlewares/verifiedEmail.middleware.ts";
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  InterServerEvents,
  SocketData,
  MatchAck,
} from "../../types/index.ts";

type IoType = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
type SocketType = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

/*
 * Random matching (services/match.service.ts). The socket that asked keeps
 * the user in the queue: when it disconnects the user stops waiting, so the
 * queue only ever holds people who are online and looking.
 */
export const registerMatchHandlers = (_io: IoType, socket: SocketType): void => {
  const { userId } = socket.data;

  socket.on("match:find", async (...args: unknown[]) => {
    // Ack-only event: the callback is the last (only) argument
    const reply = ackOf<MatchAck>(args[args.length - 1]);
    const guard = await guardEvent(socket, "match:find", undefined);
    if (!guard.ok) return reply?.({ ok: false, error: guard.error });
    try {
      // Read now, not from the handshake: the person may have verified since connecting
      const me = await findUserById(userId);
      if (!me?.emailVerified) return reply?.({ ok: false, error: UNVERIFIED_EMAIL_MESSAGE });
      const result = await findMatchService(userId, socket.data.name);
      socket.data.waitingForMatch = result.status === "waiting";
      reply?.({ ok: true, ...result });
    } catch (error) {
      logger.error({ error, userId }, "match:find failed");
      reply?.({ ok: false, error: "Couldn't look for someone. Try again" });
    }
  });

  socket.on("match:cancel", async (...args: unknown[]) => {
    const reply = ackOf<{ ok: boolean }>(args[args.length - 1]);
    const guard = await guardEvent(socket, "match:cancel", undefined);
    if (!guard.ok) return reply?.({ ok: false });
    try {
      await cancelMatchService(userId);
      socket.data.waitingForMatch = false;
      reply?.({ ok: true });
    } catch (error) {
      logger.error({ error, userId }, "match:cancel failed");
      reply?.({ ok: false });
    }
  });

  socket.on("disconnect", () => {
    if (!socket.data.waitingForMatch) return;
    cancelMatchService(userId).catch((error) =>
      logger.error({ error, userId }, "Leaving the match queue failed"),
    );
  });
};
