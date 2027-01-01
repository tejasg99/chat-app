import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import { env } from "../config/env.ts";
import { redisClient } from "../config/redis.ts";
import { Chat } from "../models/chat.model.ts";
import { Message } from "../models/message.model.ts";
import { repointLastMessage } from "../repositories/chat.repository.ts";
import { logger } from "../utils/logger.ts";
import { notExpired } from "../utils/timer.ts";
import { loadAudiences, reachable } from "./audience.service.ts";
import { forgiveOldApps, pruneDevices } from "./cryptoDevice.service.ts";
import { enqueuePhotoDeletion, processDuePhotoDeletions } from "./photoDeletion.service.ts";
import { purgeExpiredEvidenceService } from "./report.service.ts";
import { toUsers } from "../sockets/realtime.ts";
import type { StoredPhoto } from "../types/index.ts";

/*
 * Housekeeping that has to happen whether or not anyone is looking (M14):
 *   - disappearing messages whose time is up: their photos, the messages, and the
 *     chat previews that pointed at them; members are told (message:expired)
 *   - photo deletions that are due again after a failure
 *   - report evidence past its retention
 *   - devices in encrypted chats that nobody has used for 90 days
 *   - devices with an app too old for encrypted groups, unused for two weeks (M16)
 *
 * One node at a time: a lock in Redis, held for a little longer than a sweep may
 * take. Every step is safe to repeat, so a sweep that dies halfway is finished by
 * the next one.
 */

const LOCK_KEY = "sweeper:lock";
const LOCK_TTL_MS = 2 * 60 * 1000;
/** Expired messages handled per round; a sweep keeps going while there are more */
const BATCH = 200;
const MAX_ROUNDS = 20;

const RELEASE_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

/** Takes the lock if nobody holds it. Returns a release function, or null. */
const acquireLock = async (): Promise<(() => Promise<void>) | null> => {
  const token = randomUUID();
  const ok = await redisClient.set(LOCK_KEY, token, "PX", LOCK_TTL_MS, "NX");
  if (ok !== "OK") return null;
  return async () => {
    // Only our own lock: if it ran out and someone else took it, it's theirs. One step in
    // Redis, so it can't run out between the check and the delete.
    await redisClient.eval(RELEASE_SCRIPT, 1, LOCK_KEY, token);
  };
};

interface ExpiredRow {
  _id: Types.ObjectId;
  chat: Types.ObjectId;
  image?: StoredPhoto;
}

/** One batch of expired messages. Returns how many were deleted. */
const expireBatch = async (now: Date): Promise<number> => {
  const expired = await Message.find({ expiresAt: { $lte: now } })
    .select("chat image")
    .sort({ expiresAt: 1 })
    .limit(BATCH)
    .lean<ExpiredRow[]>()
    .exec();
  if (expired.length === 0) return 0;

  // 1. Photos first: the queue deletes them even if this sweep stops here
  await enqueuePhotoDeletion(...expired.map((m) => m.image));

  // 2. Previews next, so no chat points at a message that's about to go
  const ids = expired.map((m) => m._id);
  const byChat = new Map<string, string[]>();
  for (const m of expired) {
    const chatId = m.chat.toString();
    byChat.set(chatId, [...(byChat.get(chatId) ?? []), m._id.toString()]);
  }
  const affected = await Chat.find({ lastMessage: { $in: ids } })
    .select("_id")
    .lean<{ _id: Types.ObjectId }[]>()
    .exec();
  for (const { _id } of affected) {
    const newest = await Message.findOne({ chat: _id, _id: { $nin: ids }, ...notExpired(now) })
      .sort({ _id: -1 })
      .select("_id")
      .lean<{ _id: Types.ObjectId }>()
      .exec();
    await repointLastMessage(_id.toString(), newest?._id.toString() ?? null);
  }

  // 3. The messages. Replies that quoted one show no quote from now on.
  await Message.deleteMany({ _id: { $in: ids } }).exec();

  // 4. Members' devices remove them too (they also run their own timers)
  for (const audience of await loadAudiences([...byChat.keys()])) {
    toUsers(reachable(audience)).emit("message:expired", {
      chatId: audience.chatId,
      messageIds: byChat.get(audience.chatId) ?? [],
    });
  }
  return expired.length;
};

export interface SweepResult {
  expired: number;
  photos: number;
  evidence: number;
}

/** Deletes expired messages until none are left (or the round limit). */
export const expireMessages = async (now = new Date()): Promise<number> => {
  let total = 0;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const n = await expireBatch(now);
    total += n;
    if (n < BATCH) break;
  }
  return total;
};

/** One sweep, without the lock. Tests call this directly. */
export const sweepOnce = async (now = new Date()): Promise<SweepResult> => {
  // Each step on its own: one that keeps failing mustn't stop the others from ever running
  const failed: string[] = [];
  const step = async <T>(name: string, run: () => Promise<T>, none: T): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      failed.push(name);
      logger.error({ err, step: name }, "Sweep step failed; the next sweep tries it again");
      return none;
    }
  };
  const expired = await step("expire messages", () => expireMessages(now), 0);
  const evidence = await step("purge evidence", purgeExpiredEvidenceService, 0);
  const photos = await step("delete photos", () => processDuePhotoDeletions(), 0);
  const devices = await step("prune devices", () => pruneDevices(now), 0);
  await step("forgive old apps", () => forgiveOldApps(now), undefined);
  if (devices > 0) logger.info({ devices }, "Dropped unused devices from encrypted chats");
  // Still reported as a failure, after everything else had its turn
  if (failed.length) throw new Error(`Sweep steps failed: ${failed.join(", ")}`);
  return { expired, photos, evidence };
};

/** One sweep if this node gets the lock. Null when another node is sweeping. */
export const sweepWithLock = async (): Promise<SweepResult | null> => {
  const release = await acquireLock();
  if (!release) return null;
  try {
    return await sweepOnce();
  } finally {
    await release();
  }
};

/** Starts sweeping every SWEEP_INTERVAL_MS. Returns a function that stops it. */
export const startSweeper = (): (() => void) => {
  if (env.sweepIntervalMs <= 0) {
    logger.warn("Sweeper off (SWEEP_INTERVAL_MS=0): disappearing messages rely on the TTL index");
    return () => {};
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await sweepWithLock();
      if (result && (result.expired || result.photos || result.evidence)) {
        logger.info(result, "Sweep done");
      }
    } catch (err) {
      logger.error({ err }, "Sweep failed; the next one will pick it up");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), env.sweepIntervalMs);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
};
