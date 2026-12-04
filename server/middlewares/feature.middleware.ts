import type { RequestHandler } from "express";
import { features } from "../config/env.ts";
import { ApiError } from "../utils/ApiError.ts";

const messages: Record<keyof typeof features, string> = {
  googleAuth: "Google sign-in is not configured on this server",
  uploads: "Image uploads are not configured on this server",
};

// Responds 503 when an optional feature is switched off by missing env vars
export const requireFeature =
  (feature: keyof typeof features): RequestHandler =>
  (_req, _res, next) => {
    if (!features[feature]) return next(new ApiError(503, messages[feature]));
    next();
  };
