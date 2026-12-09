import Redis from "ioredis";
import { env } from "./env.ts";
import { logger } from "../utils/logger.ts";

// ─── Create a Redis client ────────────────────────────────────────────────────
// We export a factory so the Socket.io adapter can create its own
// pub + sub client pair (required by @socket.io/redis-adapter)
export const createRedisClient = (): Redis => {
  const client = new Redis(env.redisUrl, {
    // Upstash requires TLS
    tls: env.redisUrl.startsWith("rediss://") ? {} : undefined,
    maxRetriesPerRequest: 3,
    enableReadyCheck: false,
    lazyConnect: true,
  });

  client.on("connect", () => logger.info("Redis client connected"));
  client.on("error", (err) => logger.error({ err }, "Redis client error"));

  return client;
};

// ─── Singleton client for general caching ─────────────────────────────────────
export const redisClient = createRedisClient();

// ─── Cache TTL constants (seconds) ───────────────────────────────────────────
export const CACHE_TTL = {
  USER_ONLINE: 60 * 60, // 1 hour
  CHAT_LIST: 60 * 5, // 5 minutes
  USER_PROFILE: 60 * 10, // 10 minutes
} as const;

// ─── Cache helpers ────────────────────────────────────────────────────────────

// A cache is an optimisation: reads and writes that fail are logged and
// treated as a miss, so a Redis hiccup slows requests down instead of failing them.

export const setCache = async (key: string, value: unknown, ttlSeconds: number): Promise<void> => {
  try {
    await redisClient.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch (err) {
    logger.warn({ err, key }, "Cache write failed");
  }
};

export const getCache = async <T>(key: string): Promise<T | null> => {
  try {
    const raw = await redisClient.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch (err) {
    logger.warn({ err, key }, "Cache read failed");
    return null;
  }
};

/** Deleting must not fail quietly into stale data, so errors propagate. */
export const deleteCache = async (...keys: string[]): Promise<void> => {
  if (keys.length > 0) await redisClient.del(...keys);
};

/** Deletes keys matching a pattern with SCAN (never KEYS, which blocks Redis). */
export const deleteCacheByPattern = async (pattern: string): Promise<void> => {
  let cursor = "0";
  do {
    const [next, keys] = await redisClient.scan(cursor, "MATCH", pattern, "COUNT", 200);
    cursor = next;
    if (keys.length > 0) await redisClient.del(...keys);
  } while (cursor !== "0");
};

// ─── Cache keys ───────────────────────────────────────────────────────────────

/** A user's cached profile. Cleared by the User model on every write (user.model.ts). */
export const userProfileCacheKey = (userId: string): string => `user:profile:${userId}`;

// Online presence lives in services/presence.service.ts
