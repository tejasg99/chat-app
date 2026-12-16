import { rateLimit, ipKeyGenerator, type Options } from "express-rate-limit";
import type { Request } from "express";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { verifyAccessToken } from "../utils/token.ts";
import { env } from "../config/env.ts";

// Counters live in process memory. With several API nodes, swap in a shared
// store (e.g. rate-limit-redis).

type LimiterOptions = Partial<Options>;

// Rate limits are off in tests so suites can hit auth routes freely.
// Tests of the limiters themselves build them with skipInTests: false.
const make = (options: LimiterOptions, { skipInTests = true } = {}) =>
  rateLimit({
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
 * this one still holds when Redis is down.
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

export const createLoginRateLimiter = (opts?: { skipInTests?: boolean }) =>
  make(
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
    {
      windowMs: 60 * 1000,
      // A chat UI is chatty: scrolling history, reactions, read receipts
      limit: (req: Request) => (userOrIpKey(req).startsWith("user:") ? 600 : 120),
      keyGenerator: userOrIpKey,
    },
    opts,
  );

export const loginRateLimiter = createLoginRateLimiter();
export const generalRateLimiter = createGeneralRateLimiter();

export const signupRateLimiter = make({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  keyGenerator: ipKey,
});

/** Password changes and one-time-code exchanges */
export const sensitiveRateLimiter = make({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyGenerator: userOrIpKey,
});
