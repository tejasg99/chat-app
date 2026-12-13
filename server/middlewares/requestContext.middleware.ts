import { randomUUID } from "crypto";
import type { NextFunction, Request, Response } from "express";
import type { Logger } from "pino";
import { logger } from "../utils/logger.ts";

// Off by default: an IP is personal data. Turn on briefly after a deploy to check
// that TRUST_PROXY resolves the browser's address and not the proxy's.
const logClientIp = process.env.LOG_CLIENT_IP === "true";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Request id: from a trusted X-Request-Id header, or made up here */
      id: string;
      /** Logger bound to this request's id */
      log: Logger;
    }
  }
}

// Accept an incoming id (from the Next proxy or a load balancer) only if it
// looks like one, so callers can't stuff arbitrary text into our logs.
const VALID_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Gives every request an id (echoed back as X-Request-Id), a child logger
 * that stamps it on every line, and one structured log line when the
 * response finishes: method, path, status, duration and user.
 */
export const requestContext = (req: Request, res: Response, next: NextFunction): void => {
  const incoming = req.get("x-request-id");
  req.id = incoming && VALID_ID.test(incoming) ? incoming : randomUUID();
  req.log = logger.child({ reqId: req.id });
  res.setHeader("X-Request-Id", req.id);

  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";
    req.log[level](
      {
        method: req.method,
        // Path without the query string: queries can carry search terms
        path: req.originalUrl.split("?")[0],
        status: res.statusCode,
        ms: Math.round(ms * 10) / 10,
        userId: req.user?._id?.toString(),
        ...(logClientIp ? { ip: req.ip, forwardedFor: req.get("x-forwarded-for") } : {}),
      },
      "request",
    );
  });

  next();
};
