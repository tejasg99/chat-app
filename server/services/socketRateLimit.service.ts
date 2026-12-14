import { redisClient } from "../config/redis.ts";
import { logger } from "../utils/logger.ts";

/*
 * Token buckets in Redis for socket events (S3).
 *
 * Buckets are per user, not per socket, and live in Redis so the limit holds
 * across tabs, devices and API nodes: opening ten sockets doesn't buy ten
 * times the budget. Each bucket holds up to `capacity` tokens and refills at
 * `perSecond`; an event spends one token or is refused.
 *
 * If Redis is unreachable the limiter fails open (and logs): a cache outage
 * shouldn't stop people chatting.
 */

export interface BucketConfig {
  /** Burst size: events allowed back to back */
  capacity: number;
  /** Sustained rate: tokens added per second */
  perSecond: number;
}

export const SOCKET_LIMITS = {
  "message:send": { capacity: 20, perSecond: 2 },
  "message:edit": { capacity: 10, perSecond: 1 },
  "message:delete": { capacity: 10, perSecond: 1 },
  "message:react": { capacity: 20, perSecond: 3 },
  "message:read": { capacity: 30, perSecond: 5 },
  "typing:start": { capacity: 10, perSecond: 2 },
  "typing:stop": { capacity: 10, perSecond: 2 },
  "auth:refresh": { capacity: 5, perSecond: 0.1 },
  // Each find scans the queue and may create a chat: a few in a row, then one every 5 s
  "match:find": { capacity: 5, perSecond: 0.2 },
  "match:cancel": { capacity: 10, perSecond: 1 },
} as const satisfies Record<string, BucketConfig>;

export type LimitedEvent = keyof typeof SOCKET_LIMITS;

// KEYS[1] bucket; ARGV: capacity, tokens per ms, now (ms), cost.
// Returns 1 when the event may go ahead, 0 when it's over the limit.
const TOKEN_BUCKET_LUA = `
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1])
local ts = tonumber(state[2])
if tokens == nil or ts == nil then
  tokens = capacity
  ts = now
end
if now > ts then
  tokens = math.min(capacity, tokens + (now - ts) * rate)
end
local allowed = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(math.max(now, ts)))
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate) + 1000)
return allowed
`;

export const bucketKey = (event: string, userId: string): string => `rl:socket:${event}:${userId}`;

/** Spends one token from `userId`'s bucket for `event`. True if allowed. */
export const takeToken = async (
  event: string,
  userId: string,
  config: BucketConfig,
  now: number = Date.now(),
): Promise<boolean> => {
  try {
    const result = await redisClient.eval(
      TOKEN_BUCKET_LUA,
      1,
      bucketKey(event, userId),
      config.capacity,
      config.perSecond / 1000,
      now,
      1,
    );
    return Number(result) === 1;
  } catch (err) {
    logger.warn({ err, event, userId }, "Socket rate limiter unavailable, allowing event");
    return true;
  }
};

export const allowSocketEvent = (event: LimitedEvent, userId: string): Promise<boolean> =>
  takeToken(event, userId, SOCKET_LIMITS[event]);
