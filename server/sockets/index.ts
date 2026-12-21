import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import type { Server as HttpServer } from "http";
import type { Redis } from "ioredis";
import { env } from "../config/env.ts";
import { logger } from "../utils/logger.ts";
import { verifyAccessToken } from "../utils/token.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { createRedisClient } from "../config/redis.ts";
import { registerSocketHandlers } from "./socket.handler.ts";
import { setAuthIoInstance, sessionRoom } from "../controllers/auth.controller.ts";
import { isSessionActive } from "../services/session.service.ts";
import { findChatIdsByUserId } from "../repositories/chat.repository.ts";
import { chatRoom, setRealtimeServer, userRoom } from "./realtime.ts";
import { HEARTBEAT_MS, refreshSockets } from "../services/presence.service.ts";
import {
  claimConnection,
  refreshClaims,
  releaseConnection,
} from "../services/connectionLimit.service.ts";
import { spend, spendFor, type BucketConfig } from "../services/rateLimit.service.ts";
import { createClientIp } from "../utils/clientIp.ts";
import { hashSecret } from "../utils/token.ts";
import { ipKeyGenerator } from "express-rate-limit";
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  InterServerEvents,
  SocketData,
} from "../types/index.ts";

export type IoServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

export interface InitSocketOptions {
  /** Use the Redis pub/sub adapter (multi-node). Tests turn this off for the in-memory adapter. */
  redisAdapter?: boolean;
  /** Handshakes allowed per IP address, or null for no limit. Defaults to the configured one. */
  handshakeLimit?: BucketConfig | null;
}

/**
 * Largest message a client may send. The longest text (5000 characters) is at
 * most 30 kB as JSON; photos go over REST. Socket.io's default is 1 MB (S28).
 */
export const MAX_SOCKET_MESSAGE_BYTES = 64 * 1024;

export const TOO_MANY_SOCKETS = "Too many connections";

const logClientIp = process.env.LOG_CLIENT_IP === "true";

/** Off in tests, like the HTTP limits: every test client shares one address */
const defaultHandshakeLimit = (): BucketConfig | null => {
  const perMinute = env.socketHandshakesPerMinute;
  if (env.nodeEnv === "test" || perMinute === 0) return null;
  return { capacity: perMinute, perSecond: perMinute / 60 };
};

export interface SocketServer {
  io: IoServer;
  /** Closes Socket.io and the adapter's Redis clients. */
  close: () => Promise<void>;
}

export const initSocket = async (
  httpServer: HttpServer,
  { redisAdapter = true, handshakeLimit = defaultHandshakeLimit() }: InitSocketOptions = {},
): Promise<SocketServer> => {
  const clientIp = createClientIp(env.socketTrustProxy);

  const io = new Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>(
    httpServer,
    {
      cors: {
        // CLIENT_URL, MOBILE_ORIGINS, and LAN addresses in development (config/env.ts)
        origin: [...env.allowedOrigins],
        methods: ["GET", "POST"],
        credentials: true,
      },
      pingTimeout: 60000,
      pingInterval: 25000,
      maxHttpBufferSize: MAX_SOCKET_MESSAGE_BYTES,
      // No HTTP long-polling: it needs every request of a client to reach the same
      // node, and each poll is one more way in
      transports: ["websocket"],
      // Before anything is set up for the connection. A refused client retries by itself.
      allowRequest: (req, callback) => {
        const ip = clientIp(req);
        // For checking SOCKET_TRUST_PROXY after a deploy, like the request log's ip
        if (logClientIp) {
          logger.info({ ip, forwardedFor: req.headers["x-forwarded-for"] }, "Socket handshake");
        }
        if (!handshakeLimit) return callback(null, true);
        // Hashed, so Redis holds no readable addresses
        void spend("socket:handshake", hashSecret(ipKeyGenerator(ip)), handshakeLimit).then(
          (waitMs) => {
            if (waitMs > 0) logger.debug("Socket handshake rate limited");
            callback(null, waitMs === 0);
          },
        );
      },
    },
  );

  // ─── Redis Pub/Sub Adapter ──────────────────────────────────────────────────
  // Two separate clients are required — one for publishing, one for subscribing.
  // This allows Socket.io to broadcast events across multiple server instances.
  const adapterClients: Redis[] = [];
  if (redisAdapter) {
    const pubClient = createRedisClient();
    const subClient = createRedisClient();
    await Promise.all([pubClient.connect(), subClient.connect()]);
    adapterClients.push(pubClient, subClient);

    io.adapter(createAdapter(pubClient, subClient));
    logger.info("Socket.io Redis adapter initialized");
  }

  // Services broadcast through sockets/realtime.ts, whichever path made the change
  setRealtimeServer(io);

  // Auth controller — disconnects a session's sockets on logout / revocation
  setAuthIoInstance(io);

  // ─── JWT Auth Middleware ────────────────────────────────────────────────────
  // The client sends its in-memory access token in the handshake
  // (`auth: (cb) => cb({ token })`, re-read on every reconnect).
  io.use(async (socket, next) => {
    const token: unknown = socket.handshake.auth?.token;
    if (typeof token !== "string" || !token) {
      return next(new Error("Authentication token missing"));
    }

    let payload: ReturnType<typeof verifyAccessToken>;
    try {
      payload = verifyAccessToken(token);
    } catch (err) {
      // "Token expired" lets the client know a refresh will fix it
      const expired = (err as Error).name === "TokenExpiredError";
      return next(new Error(expired ? "Token expired" : "Invalid token"));
    }

    try {
      if ((await spendFor("socket:connect", payload.userId)) > 0) {
        return next(new Error(TOO_MANY_SOCKETS));
      }

      const [user, active, chatIds] = await Promise.all([
        findUserById(payload.userId),
        payload.sid ? isSessionActive(payload.sid, payload.userId) : false,
        findChatIdsByUserId(payload.userId),
      ]);

      if (!user) return next(new Error("User not found"));
      if (!active) return next(new Error("Session ended"));
      if (user.isBlocked) return next(new Error("Account is blocked"));

      socket.data.userId = user._id.toString();
      socket.data.name = user.name;
      socket.data.sessionId = payload.sid;
      socket.data.tokenExpiresAt = payload.exp * 1000;
      socket.data.chatIds = chatIds;

      // Last, so a handshake refused above never holds a place
      const { userId } = socket.data;
      const openHere = () => io.of("/").adapter.rooms.get(userRoom(userId))?.size ?? 0;
      if (!(await claimConnection(userId, socket.id, openHere))) {
        return next(new Error(TOO_MANY_SOCKETS));
      }
      socket.once("disconnect", () => void releaseConnection(userId, socket.id));
      // Gone before it got as far as connecting: "disconnect" never fires for that
      const abandoned = () => void releaseConnection(userId, socket.id);
      socket.conn.once("close", abandoned);
      if (socket.conn.readyState !== "open") abandoned();

      next();
    } catch (err) {
      logger.error({ err }, "Socket auth failed");
      next(new Error("Authentication failed"));
    }
  });

  // ─── Register Handlers ──────────────────────────────────────────────────────
  io.on("connection", (socket) => {
    logger.info(`Socket connected: ${socket.id} | User: ${socket.data.userId}`);
    // Rooms are joined before any handler runs, so nothing sent from here on is missed:
    //   session:<id>  lets logout / session revocation cut this socket from any node
    //   user:<id>     everything addressed to the user (new chats, presence, removals)
    //   chat:<id>     every chat they're in, open or not, so the whole list stays live
    socket.join([
      sessionRoom(socket.data.sessionId),
      userRoom(socket.data.userId),
      ...socket.data.chatIds.map(chatRoom),
    ]);
    registerSocketHandlers(io, socket);
  });

  // ─── Presence heartbeat ─────────────────────────────────────────────────────
  // Keeps this node's sockets' presence entries alive; if the node dies they expire
  const heartbeat = setInterval(() => {
    const local = [...io.of("/").sockets.values()].map((s) => ({
      userId: s.data.userId,
      socketId: s.id,
    }));
    Promise.all([refreshSockets(local), refreshClaims(local)]).catch((err) =>
      logger.error({ err }, "Presence heartbeat failed"),
    );
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const close = async (): Promise<void> => {
    clearInterval(heartbeat);
    setRealtimeServer(null);
    await io.close();
    await Promise.all(adapterClients.map((c) => c.quit().catch(() => undefined)));
  };

  return { io, close };
};
