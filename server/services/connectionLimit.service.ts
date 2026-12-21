import { redisClient } from "../config/redis.ts";
import { logger } from "../utils/logger.ts";
import { SOCKET_TTL_MS } from "./presence.service.ts";

/*
 * How many sockets one person may hold at once, across every node (S28). Each
 * socket is an entry in a sorted set scored by when it expires, like presence:
 * entries of a crashed node run out by themselves. It's a set of its own because
 * a claim is made during the handshake, before the socket counts as online.
 */

export const MAX_SOCKETS_PER_USER = 10;

export const claimsKey = (userId: string): string => `sockets:open:${userId}`;

// KEYS[1] claims; ARGV: now, expiry, socket id, limit, ttl. Returns 1 if there was room.
const CLAIM_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then
  return 0
end
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`;

/**
 * Takes one of the user's places. False when they're all in use. If Redis is
 * down, `openHere` (their sockets on this node) decides instead.
 */
export const claimConnection = async (
  userId: string,
  socketId: string,
  openHere: () => number,
): Promise<boolean> => {
  try {
    const now = Date.now();
    const ok = await redisClient.eval(
      CLAIM_LUA,
      1,
      claimsKey(userId),
      now,
      now + SOCKET_TTL_MS,
      socketId,
      MAX_SOCKETS_PER_USER,
      SOCKET_TTL_MS,
    );
    return Number(ok) === 1;
  } catch (err) {
    logger.warn({ err }, "Connection limit can't reach Redis, counting this node's sockets");
    return openHere() < MAX_SOCKETS_PER_USER;
  }
};

/** Best effort: a claim that can't be removed expires within SOCKET_TTL_MS. */
export const releaseConnection = async (userId: string, socketId: string): Promise<void> => {
  try {
    await redisClient.zrem(claimsKey(userId), socketId);
  } catch (err) {
    logger.warn({ err }, "Couldn't release a socket's place");
  }
};

/** Keeps this node's live sockets' claims alive. Call every HEARTBEAT_MS. */
export const refreshClaims = async (
  sockets: { userId: string; socketId: string }[],
): Promise<void> => {
  if (sockets.length === 0) return;
  const expiresAt = Date.now() + SOCKET_TTL_MS;
  const pipeline = redisClient.pipeline();
  for (const { userId, socketId } of sockets) {
    pipeline.zadd(claimsKey(userId), expiresAt, socketId);
    pipeline.pexpire(claimsKey(userId), SOCKET_TTL_MS);
  }
  await pipeline.exec();
};
