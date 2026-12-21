import { redisClient } from "../config/redis.ts";
import { logger } from "../utils/logger.ts";

/*
 * How many images, and how many bytes of them, one person may upload per day
 * (UTC). Every upload is stored at Cloudinary at our cost, and the token bucket
 * alone would still let someone send thousands a day (S19).
 */

export const UPLOAD_QUOTA = {
  count: 200,
  bytes: 250 * 1024 * 1024,
} as const;

const DAY_SECONDS = 24 * 60 * 60;

export const uploadQuotaKey = (userId: string, now: Date = new Date()): string =>
  `quota:upload:${userId}:${now.toISOString().slice(0, 10)}`;

// KEYS[1] the day's hash; ARGV: size, max count, max bytes, expiry (s).
// Counts the upload and returns 1, or returns 0 and counts nothing.
const RESERVE_LUA = `
local count = tonumber(redis.call('HGET', KEYS[1], 'count')) or 0
local bytes = tonumber(redis.call('HGET', KEYS[1], 'bytes')) or 0
local size = tonumber(ARGV[1])
if count + 1 > tonumber(ARGV[2]) or bytes + size > tonumber(ARGV[3]) then
  return 0
end
redis.call('HINCRBY', KEYS[1], 'count', 1)
redis.call('HINCRBY', KEYS[1], 'bytes', size)
redis.call('EXPIRE', KEYS[1], ARGV[4])
return 1
`;

/**
 * Counts one upload of `size` bytes against today's quota. False when it doesn't
 * fit. Allowed when Redis is down: the upload bucket still limits the rate.
 */
export const reserveUpload = async (userId: string, size: number): Promise<boolean> => {
  try {
    const ok = await redisClient.eval(
      RESERVE_LUA,
      1,
      uploadQuotaKey(userId),
      size,
      UPLOAD_QUOTA.count,
      UPLOAD_QUOTA.bytes,
      DAY_SECONDS,
    );
    return Number(ok) === 1;
  } catch (err) {
    logger.warn({ err }, "Upload quota unavailable, allowing upload");
    return true;
  }
};

/** True when today's quota is used up, so the file needn't be read at all. */
export const uploadQuotaSpent = async (userId: string): Promise<boolean> => {
  try {
    const [count, bytes] = await redisClient.hmget(uploadQuotaKey(userId), "count", "bytes");
    return Number(count) >= UPLOAD_QUOTA.count || Number(bytes) >= UPLOAD_QUOTA.bytes;
  } catch {
    return false;
  }
};
