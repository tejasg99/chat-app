import mongoose from "mongoose";
import { connectDB } from "./config/db.ts";
import { env, features } from "./config/env.ts";
import { logger } from "./utils/logger.ts";
import { redisClient } from "./config/redis.ts";
import { buildServer } from "./createServer.ts";

const startServer = async (): Promise<void> => {
  await connectDB();

  // ─── Connect standalone Redis client (used for caching) ──────────────────
  // The pub/sub clients for Socket.io are connected inside initSocket()
  await redisClient.connect();
  logger.info("Redis cache client connected");

  // ─── Build Express + HTTP + Socket.io (with Redis adapter) ─────────────────
  const server = await buildServer();

  server.httpServer.listen(env.port, () => {
    logger.info(`🚀 Server running on port ${env.port} in ${env.nodeEnv} mode`);
    logger.info(`Optional features: googleAuth=${features.googleAuth} uploads=${features.uploads}`);
  });

  // ─── Graceful Shutdown ────────────────────────────────────────────────────
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received — shutting down gracefully`);

    try {
      await server.close(); // Socket.io + HTTP server + adapter Redis clients
      await redisClient.quit();
      await mongoose.disconnect();
      logger.info("Shutdown complete");
      process.exit(0);
    } catch (err) {
      logger.error({ err }, "Error during shutdown");
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  process.on("unhandledRejection", (reason: unknown) => {
    logger.error({ reason }, "Unhandled Rejection");
    process.exit(1);
  });

  process.on("uncaughtException", (error: Error) => {
    logger.error({ err: error }, "Uncaught Exception");
    process.exit(1);
  });
};

startServer();
