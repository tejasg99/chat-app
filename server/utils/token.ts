import crypto from "crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.ts";
import type { JwtAccessPayload } from "../types/index.ts";

// ─── Access token (short-lived JWT, sent as a Bearer header) ─────────────────

/** The only algorithm tokens are signed or accepted with (S31): never "none" or an asymmetric one */
export const JWT_ALGORITHM = "HS256" as const;

export const generateAccessToken = (payload: JwtAccessPayload): string =>
  jwt.sign(payload, env.jwtAccessSecret, {
    algorithm: JWT_ALGORITHM,
    expiresIn: env.accessTokenTtlSeconds,
  });

/** Verifies signature and expiry. Throws on failure. */
export const verifyAccessToken = (token: string): JwtAccessPayload & { exp: number } =>
  jwt.verify(token, env.jwtAccessSecret, { algorithms: [JWT_ALGORITHM] }) as JwtAccessPayload & {
    exp: number;
  };

// ─── Refresh token (opaque, "<sessionId>.<secret>") ──────────────────────────

export const hashSecret = (secret: string): string =>
  crypto.createHash("sha256").update(secret).digest("hex");

export const randomSecret = (): string => crypto.randomBytes(32).toString("base64url");

export const formatRefreshToken = (sessionId: string, secret: string): string =>
  `${sessionId}.${secret}`;

export const parseRefreshToken = (token: string): { sessionId: string; secret: string } | null => {
  const [sessionId, secret, ...rest] = token.split(".");
  if (rest.length || !sessionId || !secret || !/^[a-f0-9]{24}$/.test(sessionId)) return null;
  return { sessionId, secret };
};
