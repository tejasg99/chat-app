import type { RequestHandler } from "express";
import { ApiError } from "../utils/ApiError.ts";

export const UNVERIFIED_EMAIL_MESSAGE = "Verify your email address first";

/**
 * Reaching out to people (new chats, groups, search, random match) needs a verified
 * email, so someone who signs up with another person's address gets nothing from it.
 * Runs after protect; req.user is read fresh from the database on every request.
 */
export const requireVerifiedEmail: RequestHandler = (req, _res, next) => {
  if (!req.user?.emailVerified) return next(new ApiError(403, UNVERIFIED_EMAIL_MESSAGE));
  next();
};
