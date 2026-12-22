// ─── Random matching ──────────────────────────────────────────────────────────
// "Meet someone new": a user asks to be paired with another person who is
// online and asking at the same moment. Both sides opt in, so nobody gets a
// chat from a stranger they didn't ask for.
//
// The waiting room is one Redis sorted set (user id → when they started
// waiting), shared by every API node. Claiming a partner and joining the
// queue happen in one Lua script, so two people asking at once always pair
// with each other instead of both ending up waiting.
//
// People are never paired with themselves, with anyone they've blocked or
// who blocked them, or with anyone they already have a direct chat with.
// The pair gets a new direct chat that opens with a "matched" system note.

import { redisClient } from "../config/redis.ts";
import { logger } from "../utils/logger.ts";
import { ApiError } from "../utils/ApiError.ts";
import { findUserGates, findUserIdsBlocking } from "../repositories/user.repository.ts";
import { findChatByIdWithMembers, findDirectPartnerIds } from "../repositories/chat.repository.ts";
import { chatDTOFor } from "./chatView.service.ts";
import { getOrCreateDirectChatService } from "./chat.service.ts";
import { postSystemMessage } from "./message.service.ts";
import { isOnline } from "./presence.service.ts";
import { toUsers } from "../sockets/realtime.ts";
import type { ChatDTO } from "../types/index.ts";

export const MATCH_QUEUE_KEY = "match:queue";

/** How many waiting people one request looks at (oldest first) */
const SCAN_LIMIT = 200;
/** Partners that turn out to be gone (offline, deleted) before we give up and wait */
const MAX_CLAIM_ATTEMPTS = 3;

// KEYS[1] queue. ARGV[1] the asker, ARGV[2] now (ms), ARGV[3..] ids to skip.
// Takes the longest-waiting person who isn't skipped out of the queue and
// returns their id, or adds the asker to the queue and returns false.
const CLAIM_OR_WAIT_LUA = `
local me = ARGV[1]
local skip = {}
for i = 3, #ARGV do skip[ARGV[i]] = true end
local waiting = redis.call('ZRANGE', KEYS[1], 0, ${SCAN_LIMIT - 1})
for _, id in ipairs(waiting) do
  if id ~= me and not skip[id] then
    redis.call('ZREM', KEYS[1], id, me)
    return id
  end
end
redis.call('ZADD', KEYS[1], 'NX', ARGV[2], me)
return false
`;

export type MatchResult = { status: "waiting" } | { status: "matched"; chat: ChatDTO };

/** Everyone `userId` must not be paired with: blocks either way, existing DMs. */
const peopleToSkip = async (userId: string): Promise<string[]> => {
  const [gates, blockingMe, partners] = await Promise.all([
    findUserGates([userId]),
    findUserIdsBlocking(userId),
    findDirectPartnerIds(userId),
  ]);
  const blockedByMe = (gates[0]?.blockedUsers ?? []).map(String);
  return [...new Set([...blockedByMe, ...blockingMe, ...partners])];
};

const claimOrWait = async (userId: string, skip: string[]): Promise<string | null> => {
  const result = await redisClient.eval(
    CLAIM_OR_WAIT_LUA,
    1,
    MATCH_QUEUE_KEY,
    userId,
    Date.now(),
    ...skip,
  );
  return typeof result === "string" ? result : null;
};

/**
 * Pairs `userId` with someone already waiting, or puts them in the queue.
 * When a pair is made, both get the new chat: the asker in the return value,
 * the person who was waiting as a `match:found` event.
 */
export const findMatchService = async (userId: string, name: string): Promise<MatchResult> => {
  const skip = await peopleToSkip(userId);

  for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
    const partnerId = await claimOrWait(userId, skip);
    if (!partnerId) return { status: "waiting" };

    // The queue can hold someone whose server died before it could remove
    // them. They were taken out by the claim; skip them and try again.
    if (!(await isOnline(partnerId))) {
      skip.push(partnerId);
      continue;
    }

    try {
      const { chat } = await getOrCreateDirectChatService({
        currentUserId: userId,
        targetUserId: partnerId,
        matched: true,
      });
      const partnerName = chat.members.find((m) => m._id === partnerId)?.name ?? "Someone";
      await postSystemMessage(chat._id, "random_match", { id: userId, name }, [
        { id: partnerId, name: partnerName },
      ]);
      const saved = (await findChatByIdWithMembers(chat._id))!;
      toUsers([partnerId]).emit("match:found", { chat: await chatDTOFor(partnerId, saved) });
      return { status: "matched", chat: await chatDTOFor(userId, saved) };
    } catch (err) {
      // Blocked or deleted since they joined the queue
      if (!(err instanceof ApiError)) throw err;
      logger.debug({ err, userId, partnerId }, "Random match fell through");
      skip.push(partnerId);
    }
  }

  // Everyone we tried was gone: wait for the next person instead
  await redisClient.zadd(MATCH_QUEUE_KEY, "NX", Date.now(), userId);
  return { status: "waiting" };
};

/** Takes `userId` out of the queue (cancelled, closed the tab, signed out). */
export const cancelMatchService = async (userId: string): Promise<void> => {
  await redisClient.zrem(MATCH_QUEUE_KEY, userId);
};

/** Whether `userId` is waiting to be matched. */
export const isWaitingForMatch = async (userId: string): Promise<boolean> =>
  (await redisClient.zscore(MATCH_QUEUE_KEY, userId)) !== null;
