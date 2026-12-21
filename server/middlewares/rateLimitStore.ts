import {
  MemoryStore,
  type ClientRateLimitInfo,
  type Options,
  type Store,
} from "express-rate-limit";
import { redisClient } from "../config/redis.ts";
import { hashSecret } from "../utils/token.ts";
import { logger } from "../utils/logger.ts";

// Counts a hit and returns [hits, ms left in the window]. The window starts at the first
// hit; a key that somehow has no expiry gets one, so it can't block someone forever.
const INCREMENT_LUA = `
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if hits == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { hits, ttl }
`;

// Only while the counter lives: a DECR on an expired key would leave -1 with no expiry
const DECREMENT_LUA = `
if (tonumber(redis.call('GET', KEYS[1])) or 0) > 0 then
  return redis.call('DECR', KEYS[1])
end
return 0
`;

/**
 * Counters for express-rate-limit in Redis, so the limits survive a restart and
 * hold across API nodes. While Redis is down each node counts in memory instead.
 */
export class RedisRateLimitStore implements Store {
  readonly prefix: string;
  private windowMs = 60_000;
  private readonly fallback = new MemoryStore();

  constructor(name: string) {
    this.prefix = `rl:http:${name}:`;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
    this.fallback.init(options);
  }

  // Hashed: keys hold IP addresses and emails, which Redis shouldn't keep readable
  private key(key: string): string {
    return this.prefix + hashSecret(key);
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    try {
      const [hits, ttl] = (await redisClient.eval(
        INCREMENT_LUA,
        1,
        this.key(key),
        this.windowMs,
      )) as [number, number];
      return { totalHits: Number(hits), resetTime: new Date(Date.now() + Number(ttl)) };
    } catch (err) {
      logger.warn({ err, limiter: this.prefix }, "HTTP rate limiter can't reach Redis");
      return this.fallback.increment(key);
    }
  }

  async decrement(key: string): Promise<void> {
    try {
      await redisClient.eval(DECREMENT_LUA, 1, this.key(key));
    } catch {
      await this.fallback.decrement(key);
    }
  }

  async resetKey(key: string): Promise<void> {
    await this.fallback.resetKey(key);
    await redisClient.del(this.key(key)).catch(() => undefined);
  }
}
