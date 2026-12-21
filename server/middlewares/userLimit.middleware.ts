import type { Request, RequestHandler, Response } from "express";
import { spendFor, type LimitedAction } from "../services/rateLimit.service.ts";
import { reserveUpload, uploadQuotaSpent, UPLOAD_QUOTA } from "../services/uploadQuota.service.ts";
import { ApiError } from "../utils/ApiError.ts";
import { discardBody } from "../utils/discardBody.ts";

export const RATE_LIMITED = "You're doing that too fast. Wait a moment and try again.";
export const UPLOAD_QUOTA_REACHED = `You've reached today's limit for photos (${UPLOAD_QUOTA.count} photos or ${UPLOAD_QUOTA.bytes / 1024 / 1024} MB). Try again tomorrow.`;

/** Throws a 429 with Retry-After when the signed-in user is over the limit for `action`. */
export const enforceLimit = async (
  req: Request,
  res: Response,
  action: LimitedAction,
  cost = 1,
): Promise<void> => {
  const waitMs = await spendFor(action, req.user!._id.toString(), cost);
  if (waitMs === 0) return;
  res.set("Retry-After", String(Math.ceil(waitMs / 1000)));
  throw new ApiError(429, RATE_LIMITED);
};

/**
 * Spends one token from the user's bucket for each action, in order. The buckets
 * are the ones the socket events use, so no route gets around their limits (S19).
 * Runs after `protect`.
 */
export const limitUser =
  (...actions: LimitedAction[]): RequestHandler =>
  async (req, res, next) => {
    try {
      for (const action of actions) await enforceLimit(req, res, action);
    } catch (err) {
      // Only uploads can still be sending; JSON bodies have been read by now
      await discardBody(req);
      return next(err);
    }
    next();
  };

/** Before the file is read: refuses it when today's quota is already used up. */
export const checkUploadQuota: RequestHandler = async (req, _res, next) => {
  if (!(await uploadQuotaSpent(req.user!._id.toString()))) return next();
  await discardBody(req);
  next(new ApiError(429, UPLOAD_QUOTA_REACHED));
};

/** After the file is read and before it's stored: counts it against today's quota. */
export const countUpload: RequestHandler = async (req, _res, next) => {
  if (!req.file || (await reserveUpload(req.user!._id.toString(), req.file.size))) return next();
  next(new ApiError(429, UPLOAD_QUOTA_REACHED));
};
