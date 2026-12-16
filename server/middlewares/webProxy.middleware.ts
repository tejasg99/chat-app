import crypto from "crypto";
import type { RequestHandler } from "express";
import { env } from "../config/env.ts";
import { ApiError } from "../utils/ApiError.ts";

/** Added to every /api request by the web app's proxy (client/proxy.ts) */
export const WEB_PROXY_HEADER = "x-web-proxy-secret";

const digest = (value: string): Buffer => crypto.createHash("sha256").update(value).digest();

/**
 * Refuses REST calls that didn't come through the web app. Someone calling the
 * API host directly could put any address in X-Forwarded-For and so pick the
 * IP every rate limit sees (S15); behind the web app that header can be trusted.
 *
 * Off when no secret is set (development, tests). Production won't start
 * without one (utils/productionConfig.ts). /health and the socket aren't
 * under /api and stay reachable.
 */
export const createWebProxyGate = (secret: string): RequestHandler => {
  if (!secret) return (_req, _res, next) => next();
  const expected = digest(secret);
  return (req, _res, next) => {
    if (crypto.timingSafeEqual(digest(req.get(WEB_PROXY_HEADER) ?? ""), expected)) return next();
    next(new ApiError(403, "Call the API through the web app's address"));
  };
};

export const requireWebProxy = createWebProxyGate(env.webProxySecret);
