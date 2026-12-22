import mongoose from "mongoose";
import { connectDB } from "./config/db.ts";
import { env, features } from "./config/env.ts";
import { logger } from "./utils/logger.ts";
import { redisClient } from "./config/redis.ts";
import { buildServer } from "./createServer.ts";
import { reportError } from "./utils/errorReporter.ts";
import { startSweeper } from "./services/sweeper.service.ts";

/** Longest a graceful shutdown may take before the process is forced out */
const SHUTDOWN_TIMEOUT_MS = 10_000;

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

  // Disappearing messages, photo deletions and evidence retention (M14)
  const stopSweeper = startSweeper();

  // ─── Graceful Shutdown ────────────────────────────────────────────────────
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received — shutting down gracefully`);

    // Hung connections must not keep a deploy waiting forever
    setTimeout(() => {
      logger.error("Shutdown timed out, forcing exit");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    try {
      // Order matters: stop taking sockets and requests first, then close the
      // stores they use. server.close() covers Socket.io, the HTTP server and
      // the adapter's pub/sub Redis clients.
      stopSweeper();
      await server.close();
      await redisClient.quit();
      await mongoose.disconnect();
      logger.info("Shutdown complete");
      process.exit(signal === "unhandledRejection" ? 1 : 0);
    } catch (err) {
      logger.error({ err }, "Error during shutdown");
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  process.on("unhandledRejection", (reason: unknown) => {
    logger.error({ reason }, "Unhandled Rejection");
    reportError(reason, { source: "unhandledRejection" });
    void shutdown("unhandledRejection");
  });

  process.on("uncaughtException", (error: Error) => {
    logger.error({ err: error }, "Uncaught Exception");
    reportError(error, { source: "uncaughtException" });
    // State may be corrupt: don't try to finish in-flight work
    process.exit(1);
  });
};

startServer();
