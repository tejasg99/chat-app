import type { Request, Response, NextFunction } from "express";
import { ApiError } from "../utils/ApiError.ts";
import { sessionPassedTwoFactor } from "../services/session.service.ts";

/**
 * Lets through only admins signed in with two-step (Milestone 11): the account
 * must have it on, and this session must have passed it (or turned it on).
 * Use after `protect`.
 */
export const requireAdmin = async (
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> => {
  if (req.user?.role !== "admin") return next(new ApiError(403, "Admin access required"));
  if (!req.user.twoFactorEnabled) {
    return next(
      new ApiError(403, "Turn on two-step sign-in in Settings to use moderation tools", [
        "two_factor_required",
      ]),
    );
  }
  try {
    if (!(await sessionPassedTwoFactor(req.sessionId))) {
      return next(
        new ApiError(403, "Sign in again with two-step to use moderation tools", [
          "two_factor_required",
        ]),
      );
    }
    next();
  } catch (err) {
    next(err);
  }
};
