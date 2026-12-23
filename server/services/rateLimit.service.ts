import { redisClient } from "../config/redis.ts";
import { logger } from "../utils/logger.ts";

/*
 * Token buckets in Redis, one per person and action (S3, S19).
 *
 * Buckets are per user, not per socket or request, and live in Redis so the
 * limit holds across tabs, devices, API nodes and transports: sending over REST
 * spends from the same bucket as `message:send` over the socket. Each bucket holds
 * up to `capacity` tokens and refills at `perSecond`; an action spends tokens or
 * is refused.
 *
 * If Redis is unreachable the same buckets are kept in this process instead (and
 * it's logged). A cache outage shouldn't stop people chatting, but shouldn't
 * lift the limits either: each node then enforces them on its own.
 */

export interface BucketConfig {
  /** Burst size: actions allowed back to back */
  capacity: number;
  /** Sustained rate: tokens added per second */
  perSecond: number;
}

const perHour = (n: number): number => n / 3600;

export const USER_LIMITS = {
  // ── Same names as the socket events, spent by the REST routes that do the same thing ──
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

  /** Signing a socket in reads the database, and one open connection can ask repeatedly */
  "socket:connect": { capacity: 30, perSecond: 0.5 },

  // ── REST only ──
  /** New direct chats. Opening one that exists is free */
  "chat:direct": { capacity: 10, perSecond: perHour(30) },
  "chat:group": { capacity: 5, perSecond: perHour(10) },
  /** Counted in people, not requests, and spent by new groups too */
  "chat:invite": { capacity: 150, perSecond: perHour(150) },
  /** Renames, photos, admin changes and removals: each posts a message to the whole group */
  "chat:manage": { capacity: 20, perSecond: 0.5 },
  "user:block": { capacity: 10, perSecond: 0.5 },
  /** Each change can tell every contact */
  "user:privacy": { capacity: 20, perSecond: 0.5 },
  "report:create": { capacity: 10, perSecond: perHour(10) },
  /** Search runs as people type */
  "user:search": { capacity: 30, perSecond: 1 },
  /** Photos and avatars. The daily count and size are capped too (uploadQuota.service.ts) */
  "upload:image": { capacity: 20, perSecond: 0.2 },

  // ── Encrypted chats (services/crypto.service.ts) ──
  /** Opening a chat, and each nudge that something is waiting */
  "crypto:read": { capacity: 120, perSecond: 3 },
  "crypto:write": { capacity: 120, perSecond: 2 },
  /** Each uses up one-time keys of the other person's devices */
  "crypto:claim": { capacity: 30, perSecond: 0.2 },
  /** Setting up, starting over and changing the phrase */
  "crypto:setup": { capacity: 5, perSecond: perHour(10) },
} as const satisfies Record<string, BucketConfig>;

export type LimitedAction = keyof typeof USER_LIMITS;

// KEYS[1] bucket; ARGV: capacity, tokens per ms, now (ms), cost.
// Returns 0 when the action may go ahead, else the milliseconds until it could.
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
local wait = 0
if tokens >= cost then
  tokens = tokens - cost
else
  wait = math.max(1, math.ceil((cost - tokens) / rate))
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(math.max(now, ts)))
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate) + 1000)
return wait
`;

export const bucketKey = (action: string, id: string): string => `rl:bucket:${action}:${id}`;

// ─── Fallback while Redis is down ─────────────────────────────────────────────

/** Oldest entries go first past this, so an outage can't grow memory without end */
const MAX_LOCAL_BUCKETS = 10_000;
const localBuckets = new Map<string, { tokens: number; ts: number }>();

const takeLocally = (key: string, config: BucketConfig, cost: number, now: number): number => {
  const rate = config.perSecond / 1000;
  const state = localBuckets.get(key) ?? { tokens: config.capacity, ts: now };
  const elapsed = Math.max(0, now - state.ts);
  let tokens = Math.min(config.capacity, state.tokens + elapsed * rate);
  let wait = 0;
  if (tokens >= cost) tokens -= cost;
  else wait = Math.max(1, Math.ceil((cost - tokens) / rate));

  // Re-inserted at the end, so the map stays ordered by last use
  localBuckets.delete(key);
  localBuckets.set(key, { tokens, ts: Math.max(now, state.ts) });
  if (localBuckets.size > MAX_LOCAL_BUCKETS) {
    localBuckets.delete(localBuckets.keys().next().value as string);
  }
  return wait;
};

/** Spends `cost` tokens. Returns 0 if allowed, else how long until it would be (ms). */
export const spend = async (
  action: string,
  id: string,
  config: BucketConfig,
  { cost = 1, now = Date.now() }: { cost?: number; now?: number } = {},
): Promise<number> => {
  const key = bucketKey(action, id);
  try {
    const wait = await redisClient.eval(
      TOKEN_BUCKET_LUA,
      1,
      key,
      config.capacity,
      config.perSecond / 1000,
      now,
      cost,
    );
    return Number(wait);
  } catch (err) {
    logger.warn({ err, action }, "Rate limiter can't reach Redis, limiting in this process");
    return takeLocally(key, config, cost, now);
  }
};

/** Spends from the user's bucket for `action`. Returns 0 if allowed, else the wait in ms. */
export const spendFor = (action: LimitedAction, userId: string, cost = 1): Promise<number> =>
  spend(action, userId, USER_LIMITS[action], { cost });
