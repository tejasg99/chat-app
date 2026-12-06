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
import { setIoInstance } from "../controllers/reaction.controller.ts";
import { setMessageIoInstance } from "../controllers/message.controller.ts";
import { setAuthIoInstance, sessionRoom } from "../controllers/auth.controller.ts";
import { isSessionActive } from "../services/session.service.ts";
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
}

export interface SocketServer {
  io: IoServer;
  /** Closes Socket.io and the adapter's Redis clients. */
  close: () => Promise<void>;
}

export const initSocket = async (
  httpServer: HttpServer,
  { redisAdapter = true }: InitSocketOptions = {},
): Promise<SocketServer> => {
  // Build allowed origins list from CLIENT_URL + optional MOBILE_ORIGINS
  const allowedOrigins: string[] = [env.clientUrl];
  if (env.mobileOrigins) {
    env.mobileOrigins.split(",").forEach((o) => {
      const trimmed = o.trim();
      if (trimmed) allowedOrigins.push(trimmed);
    });
  }

  const io = new Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>(
    httpServer,
    {
      cors: {
        origin: allowedOrigins,
        methods: ["GET", "POST"],
        credentials: true,
      },
      pingTimeout: 60000,
      pingInterval: 25000,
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

  // ─── Share io with reaction controller for REST-triggered broadcasts ────────
  setIoInstance(io);

  // Message controller — broadcasts image messages after Cloudinary upload
  setMessageIoInstance(io);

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
      const [user, active] = await Promise.all([
        findUserById(payload.userId),
        payload.sid ? isSessionActive(payload.sid, payload.userId) : false,
      ]);

      if (!user) return next(new Error("User not found"));
      if (!active) return next(new Error("Session ended"));
      if (user.isBlocked) return next(new Error("Account is blocked"));

      socket.data.userId = user._id.toString();
      socket.data.name = user.name;
      socket.data.email = user.email;
      socket.data.sessionId = payload.sid;
      socket.data.tokenExpiresAt = payload.exp * 1000;

      next();
    } catch (err) {
      logger.error({ err }, "Socket auth failed");
      next(new Error("Authentication failed"));
    }
  });

  // ─── Register Handlers ──────────────────────────────────────────────────────
  io.on("connection", (socket) => {
    logger.info(`Socket connected: ${socket.id} | User: ${socket.data.userId}`);
    // Lets logout / session revocation cut this socket from any node
    socket.join(sessionRoom(socket.data.sessionId));
    registerSocketHandlers(io, socket);
  });

  const close = async (): Promise<void> => {
    await io.close();
    await Promise.all(adapterClients.map((c) => c.quit().catch(() => undefined)));
  };

  return { io, close };
};
