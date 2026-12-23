import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";
import { env } from "../config/env.ts";
import {
  formatRefreshToken,
  generateAccessToken,
  hashSecret,
  parseRefreshToken,
  randomSecret,
} from "../utils/token.ts";
import {
  createSessionDoc,
  findActiveSessionsByUser,
  findSessionById,
  revokeSessionById,
  revokeUserSessions,
  rotateSessionToken,
} from "../repositories/session.repository.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { removeDevicesOfSessions } from "./cryptoDevice.service.ts";
import type { ISession } from "../models/session.model.ts";
import type { IUser, SessionDTO, SessionMeta } from "../types/index.ts";

/**
 * How long the previous refresh token keeps working after a rotation. Two tabs
 * share one cookie and may refresh at the same moment; the loser of that race
 * presents the token the winner just replaced. Inside this window that is
 * treated as a race, not theft.
 */
export const ROTATION_GRACE_MS = 30_000;

/** However active a session is, it ends this long after sign-in (S31) */
export const SESSION_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** How long a password or Google check counts as fresh for sensitive changes */
export const REAUTH_WINDOW_MS = 10 * 60 * 1000;

/** The idle expiry, capped at the absolute one */
const sessionExpiry = (signedInAt: Date = new Date()): Date =>
  new Date(
    Math.min(
      Date.now() + env.refreshTokenTtlSeconds * 1000,
      signedInAt.getTime() + SESSION_MAX_AGE_MS,
    ),
  );

const accessTokenFor = (user: IUser, sessionId: string): string =>
  generateAccessToken({ userId: user._id.toString(), sid: sessionId });

export interface IssuedSession {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
}

export interface RefreshedSession {
  user: IUser;
  sessionId: string;
  accessToken: string;
  /** null when a concurrent refresh already rotated the token (the cookie jar has the new one) */
  refreshToken: string | null;
}

/** Signs a user in on a new device: creates a session and its first token pair. */
export const createSession = async (
  user: IUser,
  meta: SessionMeta,
  opts: { twoFactor?: boolean } = {},
): Promise<IssuedSession> => {
  const secret = randomSecret();
  const session = await createSessionDoc({
    userId: user._id.toString(),
    tokenHash: hashSecret(secret),
    expiresAt: sessionExpiry(),
    meta,
    twoFactor: opts.twoFactor,
  });
  const sessionId = session._id.toString();
  return {
    sessionId,
    accessToken: accessTokenFor(user, sessionId),
    refreshToken: formatRefreshToken(sessionId, secret),
  };
};

/**
 * Exchanges a refresh token for a new access token and a rotated refresh token.
 * Presenting a token that was already rotated (outside the grace window) means
 * it was copied: the whole session is revoked.
 * `onReuse` lets the caller cut the session's live sockets.
 */
export const refreshSession = async (
  token: string,
  meta: Pick<SessionMeta, "ip" | "userAgent">,
  onRevoked?: (sessionIds: string[]) => void,
): Promise<RefreshedSession> => {
  const parsed = parseRefreshToken(token);
  if (!parsed) throw new ApiError(401, "Invalid refresh token");

  const session = await findSessionById(parsed.sessionId);
  if (
    !session ||
    session.revokedAt ||
    session.expiresAt.getTime() <= Date.now() ||
    session.createdAt.getTime() + SESSION_MAX_AGE_MS <= Date.now()
  ) {
    throw new ApiError(401, "Session has ended, please log in again");
  }

  const user = await findUserById(session.user.toString());
  if (!user || user.isBlocked) {
    await revokeSessionById(parsed.sessionId, "banned");
    onRevoked?.([parsed.sessionId]);
    throw new ApiError(user ? 403 : 401, user ? "Your account has been blocked" : "User not found");
  }

  const incomingHash = hashSecret(parsed.secret);

  if (incomingHash === session.tokenHash) {
    const secret = randomSecret();
    const rotated = await rotateSessionToken(parsed.sessionId, incomingHash, {
      tokenHash: hashSecret(secret),
      expiresAt: sessionExpiry(session.createdAt),
      meta,
    });
    if (rotated) {
      return {
        user,
        sessionId: parsed.sessionId,
        accessToken: accessTokenFor(user, parsed.sessionId),
        refreshToken: formatRefreshToken(parsed.sessionId, secret),
      };
    }
    // Lost a race with another refresh using the same token: fall through and
    // judge it against the freshly rotated session.
    const latest = await findSessionById(parsed.sessionId);
    if (latest && !latest.revokedAt && isWithinGrace(latest, incomingHash)) {
      return graceResult(user, parsed.sessionId);
    }
  } else if (isWithinGrace(session, incomingHash)) {
    return graceResult(user, parsed.sessionId);
  }

  // A rotated-out token came back: treat it as stolen and end the session.
  await revokeSessionById(parsed.sessionId, "reuse");
  await removeDevicesOfSessions([parsed.sessionId]);
  onRevoked?.([parsed.sessionId]);
  logger.warn(
    { sessionId: parsed.sessionId, userId: user._id.toString(), ip: meta.ip },
    "Refresh token reuse detected, session revoked",
  );
  throw new ApiError(401, "Session has ended, please log in again");
};

const isWithinGrace = (session: ISession, hash: string): boolean =>
  session.prevTokenHash === hash &&
  !!session.rotatedAt &&
  Date.now() - session.rotatedAt.getTime() < ROTATION_GRACE_MS;

const graceResult = (user: IUser, sessionId: string): RefreshedSession => ({
  user,
  sessionId,
  accessToken: accessTokenFor(user, sessionId),
  refreshToken: null,
});

/** True when the session exists, belongs to the user and hasn't ended. */
export const isSessionActive = async (sessionId: string, userId: string): Promise<boolean> => {
  const session = await findSessionById(sessionId);
  return (
    !!session &&
    !session.revokedAt &&
    session.user.toString() === userId &&
    session.expiresAt.getTime() > Date.now() &&
    session.createdAt.getTime() + SESSION_MAX_AGE_MS > Date.now()
  );
};

// Ending a session on purpose also takes its device out of encrypted chats (M15)
export const endSession = async (sessionId: string): Promise<boolean> => {
  const ended = await revokeSessionById(sessionId, "logout");
  await removeDevicesOfSessions([sessionId]);
  return ended;
};

export const endAllSessions = async (
  userId: string,
  reason:
    | "logout_all"
    | "password_change"
    | "banned"
    | "account_deleted"
    | "google_claim"
    | "password_reset"
    | "two_factor_change" = "logout_all",
  exceptSessionId?: string,
): Promise<string[]> => {
  const ended = await revokeUserSessions(userId, reason, exceptSessionId);
  await removeDevicesOfSessions(ended);
  return ended;
};

/** Revokes one of the user's own sessions. 404 if it isn't theirs or is already gone. */
export const revokeOwnSession = async (userId: string, sessionId: string): Promise<void> => {
  const session = await findSessionById(sessionId);
  if (!session || session.user.toString() !== userId || session.revokedAt) {
    throw new ApiError(404, "Session not found");
  }
  await revokeSessionById(sessionId, "revoked");
  await removeDevicesOfSessions([sessionId]);
};

export const listSessions = async (
  userId: string,
  currentSessionId?: string,
): Promise<SessionDTO[]> => {
  const sessions = await findActiveSessionsByUser(userId);
  return sessions.map((s) => ({
    _id: s._id.toString(),
    platform: s.platform,
    userAgent: s.userAgent,
    ip: s.ip,
    createdAt: s.createdAt.toISOString(),
    lastUsedAt: s.lastUsedAt.toISOString(),
    current: s._id.toString() === currentSessionId,
  }));
};

/**
 * Session id for a logout request, but only if the refresh token's secret is
 * genuine (current or just-rotated). A bare session id can't end a session.
 */
export const verifiedSessionIdFromRefreshToken = async (
  token: string | undefined,
): Promise<string | null> => {
  const parsed = token ? parseRefreshToken(token) : null;
  if (!parsed) return null;
  const session = await findSessionById(parsed.sessionId);
  if (!session) return null;
  const hash = hashSecret(parsed.secret);
  return hash === session.tokenHash || hash === session.prevTokenHash ? parsed.sessionId : null;
};

/**
 * True when the person proved who they are in this session within the last
 * REAUTH_WINDOW_MS: by signing in, or again with their password or Google (S31).
 */
export const isRecentlyAuthenticated = async (sessionId: string | undefined): Promise<boolean> => {
  if (!sessionId) return false;
  const session = await findSessionById(sessionId);
  if (!session || session.revokedAt) return false;
  const last = Math.max(session.createdAt.getTime(), session.reauthAt?.getTime() ?? 0);
  return Date.now() - last < REAUTH_WINDOW_MS;
};

/** True when this session passed two-step sign-in (or turned it on) */
export const sessionPassedTwoFactor = async (sessionId: string | undefined): Promise<boolean> => {
  if (!sessionId) return false;
  const session = await findSessionById(sessionId);
  return !!session && !session.revokedAt && !!session.twoFactorAt;
};
