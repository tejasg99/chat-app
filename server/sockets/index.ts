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
import { setAuthIoInstance } from "../controllers/auth.controller.ts";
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

  // Auth controller — broadcasts user:offline on REST logout
  setAuthIoInstance(io);

  // ─── JWT Auth Middleware ────────────────────────────────────────────────────
  io.use(async (socket, next) => {
    try {
      const token: string | undefined =
        socket.handshake.auth?.token ??
        socket.handshake.headers?.cookie
          ?.split(";")
          .find((c) => c.trim().startsWith("accessToken="))
          ?.split("=")[1];

      if (!token) return next(new Error("Authentication token missing"));

      const payload = verifyAccessToken(token);
      const user = await findUserById(payload.userId);

      if (!user) return next(new Error("User not found"));
      if (user.isBlocked) return next(new Error("Account is blocked"));

      socket.data.userId = user._id.toString();
      socket.data.name = user.name;
      socket.data.email = user.email;

      next();
    } catch {
      next(new Error("Invalid or expired token"));
    }
  });

  // ─── Register Handlers ──────────────────────────────────────────────────────
  io.on("connection", (socket) => {
    logger.info(`Socket connected: ${socket.id} | User: ${socket.data.userId}`);
    registerSocketHandlers(io, socket);
  });

  const close = async (): Promise<void> => {
    await io.close();
    await Promise.all(adapterClients.map((c) => c.quit().catch(() => undefined)));
  };

  return { io, close };
};
