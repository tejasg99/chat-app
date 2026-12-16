import { ipKeyGenerator } from "express-rate-limit";
import { redisClient } from "../config/redis.ts";
import { hashSecret } from "../utils/token.ts";
import { logger } from "../utils/logger.ts";

/*
 * Limits password guessing (S15). Two counters, both in Redis so they survive
 * restarts and hold across API nodes:
 *
 *   per account  After FREE_FAILURES wrong passwords each further try has to wait,
 *                5 s at first and doubling up to MAX_DELAY. Never a lockout: waiting
 *                always works, so guessing is slow but the owner isn't shut out.
 *   per IP       IP_LIMIT failures per window, whichever accounts they were for.
 *
 * A stranger failing on purpose could still keep an account waiting, so an
 * address the owner has signed in from before gets a counter of its own.
 *
 * An attempt is counted before the password is checked and taken back when it
 * turns out right. Counting afterwards would let a burst of parallel guesses
 * all through. If Redis is unreachable attempts are allowed (and logged), like
 * the socket limits; the in-memory limiter on the route still applies.
 */

export const LOGIN_LIMITS = {
  FREE_FAILURES: 5,
  BASE_DELAY_MS: 5_000,
  MAX_DELAY_MS: 5 * 60_000,
  /** Failures are forgotten this long after the last one */
  ACCOUNT_MEMORY_MS: 60 * 60_000,
  IP_LIMIT: 30,
  IP_WINDOW_MS: 15 * 60_000,
  KNOWN_IP_SECONDS: 60 * 24 * 60 * 60,
} as const;

// KEYS: account, ip. ARGV: now, free failures, base delay, max delay, memory, ip limit, ip window.
// Returns 0 and counts the attempt, or the milliseconds to wait and counts nothing.
const BEGIN_ATTEMPT_LUA = `
local now = tonumber(ARGV[1])
local ipCount = tonumber(redis.call('GET', KEYS[2])) or 0
if ipCount >= tonumber(ARGV[6]) then
  return math.max(redis.call('PTTL', KEYS[2]), 1000)
end
local blockedUntil = tonumber(redis.call('HGET', KEYS[1], 'until')) or 0
if blockedUntil > now then
  return blockedUntil - now
end
local failures = (tonumber(redis.call('HGET', KEYS[1], 'failures')) or 0) + 1
local over = failures - tonumber(ARGV[2])
local delay = 0
if over >= 0 then
  delay = math.min(tonumber(ARGV[4]), tonumber(ARGV[3]) * 2 ^ math.min(over, 30))
end
redis.call('HSET', KEYS[1], 'failures', tostring(failures), 'until', string.format('%.0f', now + delay))
redis.call('PEXPIRE', KEYS[1], ARGV[5])
if redis.call('INCR', KEYS[2]) == 1 then
  redis.call('PEXPIRE', KEYS[2], ARGV[7])
end
return 0
`;

// Only while the counter lives: a DECR on an expired key would leave -1 with no expiry
const REFUND_IP_LUA = `
if (tonumber(redis.call('GET', KEYS[1])) or 0) > 0 then
  return redis.call('DECR', KEYS[1])
end
return 0
`;

// Hashed, so Redis holds no readable emails or addresses
const accountId = (email: string): string => hashSecret(email.trim().toLowerCase());
const ipId = (ip: string): string => hashSecret(ipKeyGenerator(ip));

const knownIpKey = (email: string, ip: string) => `login:known:${accountId(email)}:${ipId(ip)}`;
const ipKey = (ip: string) => `login:fail:ip:${ipId(ip)}`;
const accountKey = (email: string, ip: string, known: boolean) =>
  known
    ? `login:fail:known:${accountId(email)}:${ipId(ip)}`
    : `login:fail:account:${accountId(email)}`;

export interface LoginAttempt {
  /** 0 when the attempt may go ahead, else how long to wait */
  retryAfterMs: number;
  /** Call once the password proved right: clears the count and remembers the address */
  succeed: () => Promise<void>;
}

export const beginLoginAttempt = async (
  email: string,
  ip: string,
  now: number = Date.now(),
): Promise<LoginAttempt> => {
  try {
    const known = (await redisClient.exists(knownIpKey(email, ip))) === 1;
    const account = accountKey(email, ip, known);
    const wait = await redisClient.eval(
      BEGIN_ATTEMPT_LUA,
      2,
      account,
      ipKey(ip),
      now,
      LOGIN_LIMITS.FREE_FAILURES,
      LOGIN_LIMITS.BASE_DELAY_MS,
      LOGIN_LIMITS.MAX_DELAY_MS,
      LOGIN_LIMITS.ACCOUNT_MEMORY_MS,
      LOGIN_LIMITS.IP_LIMIT,
      LOGIN_LIMITS.IP_WINDOW_MS,
    );

    return {
      retryAfterMs: Number(wait),
      succeed: async () => {
        try {
          await Promise.all([
            redisClient.del(account),
            redisClient.eval(REFUND_IP_LUA, 1, ipKey(ip)),
            redisClient.set(knownIpKey(email, ip), "1", "EX", LOGIN_LIMITS.KNOWN_IP_SECONDS),
          ]);
        } catch (err) {
          logger.warn({ err }, "Couldn't clear login failures");
        }
      },
    };
  } catch (err) {
    logger.warn({ err }, "Login throttle unavailable, allowing attempt");
    return { retryAfterMs: 0, succeed: async () => {} };
  }
};
