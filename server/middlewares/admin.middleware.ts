import type { Request, Response, NextFunction } from "express";
import { ApiError } from "../utils/ApiError.ts";

/** Lets through only signed-in users with role "admin". Use after `protect`. */
export const requireAdmin = (req: Request, _res: Response, next: NextFunction): void => {
  if (req.user?.role !== "admin") return next(new ApiError(403, "Admin access required"));
  next();
};
