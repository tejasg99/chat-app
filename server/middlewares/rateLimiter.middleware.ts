import rateLimit from "express-rate-limit";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { env } from "../config/env.ts";

// Rate limits are off in tests so suites can hit auth routes freely
const skip = (): boolean => env.nodeEnv === "test";

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip,
  message: createApiResponse(429, "Too many requests, please try again later"),
});

export const generalRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip,
  message: createApiResponse(429, "Too many requests, please try again later"),
});
