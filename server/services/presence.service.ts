// ─── Presence ─────────────────────────────────────────────────────────────────
// A user is online while they have at least one live socket on any node.
//
// Each socket is an entry in a per-user Redis sorted set, scored by when it
// expires. Every node refreshes its own sockets' entries on a heartbeat, so
// entries left behind by a node that crashed or was restarted (whose
// disconnect handlers never ran) expire on their own instead of keeping
// users "online" forever. Two tabs, two devices or two nodes don't fight:
// closing one socket leaves the user online.
//
// When the last socket closes we wait a short grace period before announcing
// "offline", so a page reload doesn't flash offline to contacts. Presence
// events go only to people who share a chat with the user, and only as far as
// both sides' settings and block lists allow (utils/privacy.ts).

import { redisClient } from "../config/redis.ts";
import { env } from "../config/env.ts";
import { logger } from "../utils/logger.ts";
import { findUserGates, setUserOnlineStatus } from "../repositories/user.repository.ts";
import { areContacts, findContactIds } from "../repositories/chat.repository.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { canSeePresence, type PrivacySubject } from "../utils/privacy.ts";
import { toUsers } from "../sockets/realtime.ts";

/** How long a socket entry lives without a heartbeat */
export const SOCKET_TTL_MS = 60_000;
/** How often each node refreshes its sockets' entries */
export const HEARTBEAT_MS = 20_000;

export const presenceKey = (userId: string): string => `presence:sockets:${userId}`;

/** Adds a socket. True when it is the user's only live socket. */
export const connectionOpened = async (userId: string, socketId: string): Promise<boolean> => {
  const key = presenceKey(userId);
  const now = Date.now();
  const results = await redisClient
    .multi()
    .zremrangebyscore(key, "-inf", now) // drop expired entries
    .zadd(key, now + SOCKET_TTL_MS, socketId)
    .pexpire(key, SOCKET_TTL_MS)
    .zcard(key)
    .exec();
  return Number(results?.[3]?.[1]) === 1;
};

/** Removes a socket. True when the user has no live sockets left. */
export const connectionClosed = async (userId: string, socketId: string): Promise<boolean> => {
  const key = presenceKey(userId);
  const results = await redisClient
    .multi()
    .zrem(key, socketId)
    .zremrangebyscore(key, "-inf", Date.now())
    .zcard(key)
    .exec();
  return Number(results?.[2]?.[1]) === 0;
};

export const isOnline = async (userId: string): Promise<boolean> =>
  (await redisClient.zcount(presenceKey(userId), Date.now(), "+inf")) > 0;

/** The subset of `userIds` with at least one live socket. */
export const onlineAmong = async (userIds: string[]): Promise<string[]> => {
  if (userIds.length === 0) return [];
  const now = Date.now();
  const pipeline = redisClient.pipeline();
  userIds.forEach((id) => pipeline.zcount(presenceKey(id), now, "+inf"));
  const results = (await pipeline.exec()) ?? [];
  return userIds.filter((_, i) => Number(results[i]?.[1]) > 0);
};

/** Extends the entries of this node's live sockets. Call every HEARTBEAT_MS. */
export const refreshSockets = async (
  sockets: { userId: string; socketId: string }[],
): Promise<void> => {
  if (sockets.length === 0) return;
  const expiresAt = Date.now() + SOCKET_TTL_MS;
  const pipeline = redisClient.pipeline();
  for (const { userId, socketId } of sockets) {
    // XX: only refresh entries that still exist (never resurrect a closed socket)
    pipeline.zadd(presenceKey(userId), "XX", expiresAt, socketId);
    pipeline.pexpire(presenceKey(userId), SOCKET_TTL_MS);
  }
  await pipeline.exec();
};

/** Earliest expiry among the user's entries (ms since epoch), or null. */
const nextExpiry = async (userId: string): Promise<number | null> => {
  const [, score] = await redisClient.zrange(presenceKey(userId), 0, 0, "WITHSCORES");
  return score ? Number(score) : null;
};

/** The user's contacts who may see them (`viewers`), and those they may see (`visible`). */
const presenceCircle = async (
  userId: string,
): Promise<{ viewers: string[]; visible: string[] }> => {
  const ids = await findContactIds(userId);
  const gates = await findUserGates([userId, ...ids]);
  const me: PrivacySubject = gates.find((u) => u._id.toString() === userId) ?? { _id: userId };
  const others = gates.filter((u) => u._id.toString() !== userId);
  const idsOf = (list: typeof gates) => list.map((u) => u._id.toString());
  return {
    viewers: idsOf(others.filter((u) => canSeePresence(u, me, true))),
    visible: idsOf(others.filter((u) => canSeePresence(me, u, true))),
  };
};

const presenceViewers = async (userId: string): Promise<string[]> =>
  (await presenceCircle(userId)).viewers;

/** Tells `viewerIds` where the user stands now: online, or offline and since when. */
const sendPresenceOf = async (userId: string, viewerIds: string[]): Promise<void> => {
  if (viewerIds.length === 0) return;
  if (await isOnline(userId)) {
    toUsers(viewerIds).emit("user:online", { userId });
    return;
  }
  const user = await findUserById(userId);
  if (!user?.lastSeen) return;
  toUsers(viewerIds).emit("user:offline", {
    userId,
    lastSeen: new Date(user.lastSeen).toISOString(),
  });
};

/** After a block, an unblock or an accepted request: what each may now see of the other. */
export const syncPresenceBetween = async (a: string, b: string): Promise<void> => {
  const [gates, isContact] = await Promise.all([findUserGates([a, b]), areContacts(a, b)]);
  const gateOf = (id: string) => gates.find((u) => u._id.toString() === id) ?? { _id: id };
  for (const [viewer, subject] of [
    [a, b],
    [b, a],
  ]) {
    if (isContact && canSeePresence(gateOf(viewer), gateOf(subject), true)) {
      await sendPresenceOf(subject, [viewer]);
    } else {
      toUsers([viewer]).emit("user:hidden", { userId: subject });
    }
  }
};

/** After the user changes who sees their last seen, which also decides whose they see. */
export const presencePrivacyChanged = async (userId: string): Promise<void> => {
  const [contacts, { viewers, visible }] = await Promise.all([
    findContactIds(userId),
    presenceCircle(userId),
  ]);
  toUsers(contacts.filter((id) => !viewers.includes(id))).emit("user:hidden", { userId });
  await sendPresenceOf(userId, viewers);
  toUsers([userId]).emit("presence:snapshot", { online: await onlineAmong(visible) });
};

// Offline announcements waiting out the grace period, by user (this node only)
const pendingOffline = new Map<string, NodeJS.Timeout>();

/**
 * Call when a socket connects. Announces the user online to their contacts
 * unless they were only gone for a moment (still inside the grace period).
 * Returns true when this is the user's only live socket.
 */
export const userSocketConnected = async (userId: string, socketId: string): Promise<boolean> => {
  const first = await connectionOpened(userId, socketId);

  // Back before the offline announcement: contacts never saw them leave
  const pending = pendingOffline.get(userId);
  if (pending) {
    clearTimeout(pending);
    pendingOffline.delete(userId);
    return first;
  }
  if (!first) return false;

  await setUserOnlineStatus(userId, true);
  toUsers(await presenceViewers(userId)).emit("user:online", { userId });
  return true;
};

const scheduleOfflineCheck = (userId: string, delayMs: number, attempt: number) => {
  clearTimeout(pendingOffline.get(userId));
  const timer = setTimeout(() => {
    pendingOffline.delete(userId);
    void goOffline(userId, attempt);
  }, delayMs);
  timer.unref();
  pendingOffline.set(userId, timer);
};

/**
 * Call when a socket disconnects. After the grace period, announces the user
 * offline unless they still have (or are back with) a live socket on any node.
 * Checked even when other entries remain, since those may be stale ones left
 * by a node that died.
 */
export const userSocketDisconnected = async (userId: string, socketId: string): Promise<void> => {
  await connectionClosed(userId, socketId);
  scheduleOfflineCheck(userId, env.presenceGraceMs, 0);
};

// Entries left by a crashed node keep a user "online" until they expire, so
// the offline check waits them out (a few times at most: if the user really
// is connected elsewhere, that node announces offline when they leave).
const MAX_OFFLINE_RECHECKS = 3;

const goOffline = async (userId: string, attempt: number): Promise<void> => {
  try {
    if (await isOnline(userId)) {
      const expiry = await nextExpiry(userId);
      if (expiry && attempt < MAX_OFFLINE_RECHECKS) {
        scheduleOfflineCheck(userId, Math.max(expiry - Date.now(), 0) + 250, attempt + 1);
      }
      return;
    }
    const lastSeen = new Date();
    await setUserOnlineStatus(userId, false, lastSeen);
    toUsers(await presenceViewers(userId)).emit("user:offline", {
      userId,
      lastSeen: lastSeen.toISOString(),
    });
  } catch (err) {
    logger.error({ err }, `Failed to mark ${userId} offline`);
  }
};

/** Which contacts are online right now, of those the user may see. */
export const onlineContacts = async (userId: string): Promise<string[]> =>
  onlineAmong((await presenceCircle(userId)).visible);
