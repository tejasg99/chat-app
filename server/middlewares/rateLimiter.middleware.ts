import { rateLimit, ipKeyGenerator, type Options } from "express-rate-limit";
import type { Request } from "express";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { readPhotoUrl } from "../utils/photoUrl.ts";
import { verifyAccessToken } from "../utils/token.ts";
import { env } from "../config/env.ts";
import { RedisRateLimitStore } from "./rateLimitStore.ts";

// Counters live in Redis (rateLimitStore.ts), so they hold across restarts and API nodes.

type LimiterOptions = Partial<Options>;

// Rate limits are off in tests so suites can hit auth routes freely.
// Tests of the limiters themselves build them with skipInTests: false.
// `name` keeps each limiter's counters apart.
const make = (name: string, options: LimiterOptions, { skipInTests = true } = {}) =>
  rateLimit({
    store: new RedisRateLimitStore(name),
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: () => skipInTests && env.nodeEnv === "test",
    message: createApiResponse(429, "Too many requests, please try again later"),
    ...options,
  });

const ipKey = (req: Request): string => ipKeyGenerator(req.ip ?? "");

/**
 * Failed logins per IP + email. Successful logins don't count. The real limits on
 * guessing are per account and per IP, in Redis (services/loginThrottle.service.ts);
 * this one falls back to memory, so it still holds when Redis is down.
 */
export const loginKey = (req: Request): string =>
  `${ipKey(req)}|${String(req.body?.email ?? "")
    .trim()
    .toLowerCase()}`;

/** Signed-in requests are counted per user, everything else per IP. */
export const userOrIpKey = (req: Request): string => {
  const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (token) {
    try {
      return `user:${verifyAccessToken(token).userId}`;
    } catch {
      // fall through to IP
    }
  }
  return `ip:${ipKey(req)}`;
};

/**
 * Photo links carry no token, but a signed link names its reader: counted per reader,
 * so a page of photos doesn't use up what everyone behind one address shares.
 */
const photoReader = (req: Request): string | null => {
  const messageId = /^\/photos\/([a-f0-9]{24})$/i.exec(req.path)?.[1];
  return messageId ? (readPhotoUrl(messageId, req.query)?.viewerId ?? null) : null;
};

const generalKey = (req: Request): string => {
  const reader = photoReader(req);
  return reader ? `user:photos:${reader}` : userOrIpKey(req);
};

export const createLoginRateLimiter = (opts?: { skipInTests?: boolean }) =>
  make(
    "login",
    {
      windowMs: 15 * 60 * 1000,
      limit: 10,
      skipSuccessfulRequests: true,
      keyGenerator: loginKey,
      message: createApiResponse(429, "Too many failed sign-in attempts, try again later"),
    },
    opts,
  );

export const createGeneralRateLimiter = (opts?: { skipInTests?: boolean }) =>
  make(
    "general",
    {
      windowMs: 60 * 1000,
      // A chat UI is chatty: scrolling history, reactions, read receipts
      limit: (req: Request) => (generalKey(req).startsWith("user:") ? 600 : 120),
      keyGenerator: generalKey,
    },
    opts,
  );

export const loginRateLimiter = createLoginRateLimiter();
export const generalRateLimiter = createGeneralRateLimiter();

export const signupRateLimiter = make("signup", {
  windowMs: 60 * 60 * 1000,
  limit: 20,
  keyGenerator: ipKey,
});

/** Password changes and one-time-code exchanges */
export const sensitiveRateLimiter = make("sensitive", {
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyGenerator: userOrIpKey,
});
