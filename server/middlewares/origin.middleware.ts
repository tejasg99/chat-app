import type { Request, Response, NextFunction } from "express";
import { env } from "../config/env.ts";
import { ApiError } from "../utils/ApiError.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses state-changing auth requests sent from another site (login CSRF, S29).
 * Browsers always send Origin on a cross-site POST, so one that isn't ours is
 * refused. Native apps and server-to-server callers send none and pass: they
 * can't be made to send a request by a page they didn't open.
 *
 * The web app's /api rewrite forwards the browser's Origin, which is CLIENT_URL.
 */
export const requireAllowedOrigin = (req: Request, _res: Response, next: NextFunction): void => {
  if (SAFE_METHODS.has(req.method)) return next();
  const origin = req.get("origin");
  if (!origin || env.allowedOrigins.includes(origin)) return next();
  next(new ApiError(403, "Request refused: unknown origin"));
};
