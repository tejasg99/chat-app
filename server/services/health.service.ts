import mongoose from "mongoose";
import { redisClient } from "../config/redis.ts";

export type CheckStatus = "up" | "down";

export interface HealthReport {
  status: "OK" | "DEGRADED";
  checks: { mongo: CheckStatus; redis: CheckStatus };
}

const CHECK_TIMEOUT_MS = 2000;

const withTimeout = <T>(promise: Promise<T>, ms = CHECK_TIMEOUT_MS): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms).unref()),
  ]);

const check = async (probe: () => Promise<unknown>): Promise<CheckStatus> => {
  try {
    await withTimeout(probe());
    return "up";
  } catch {
    return "down";
  }
};

/** Pings Mongo and Redis. Either one down makes the whole service DEGRADED. */
export const checkHealth = async (): Promise<HealthReport> => {
  const [mongo, redis] = await Promise.all([
    check(async () => {
      const db = mongoose.connection.db;
      if (mongoose.connection.readyState !== 1 || !db) throw new Error("not connected");
      await db.admin().ping();
    }),
    check(async () => {
      if ((await redisClient.ping()) !== "PONG") throw new Error("bad ping");
    }),
  ]);
  return {
    status: mongo === "up" && redis === "up" ? "OK" : "DEGRADED",
    checks: { mongo, redis },
  };
};
