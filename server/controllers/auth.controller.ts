import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import passport from "passport";
import {
  signupService,
  loginService,
  changePasswordService,
  createMobileAuthCode,
  redeemMobileAuthCode,
} from "../services/auth.service.ts";
import {
  createSession,
  refreshSession,
  endSession,
  endAllSessions,
  listSessions,
  revokeOwnSession,
  verifiedSessionIdFromRefreshToken,
} from "../services/session.service.ts";
import {
  sendVerificationEmail,
  sendVerificationEmailInBackground,
  verifyEmailService,
  requestPasswordReset,
  resetPasswordService,
} from "../services/accountEmail.service.ts";
import {
  signupSchema,
  loginSchema,
  changePasswordSchema,
  mobileCodeSchema,
  verifyEmailSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from "../validations/auth.validation.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { beginLoginAttempt } from "../services/loginThrottle.service.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { ApiError } from "../utils/ApiError.ts";
import { env } from "../config/env.ts";
import { toSelfUser } from "../utils/serializers.ts";
import {
  REFRESH_COOKIE,
  OAUTH_STATE_COOKIE,
  setSessionCookies,
  clearSessionCookies,
  setOAuthStateCookie,
  clearOAuthStateCookie,
} from "../utils/authCookies.ts";
import { verifyAccessToken } from "../utils/token.ts";
import { logger } from "../utils/logger.ts";
import type { IUser, SessionMeta, ServerToClientEvents } from "../types/index.ts";
import type { Server } from "socket.io";

// The io instance is injected so session changes can cut live sockets
let ioInstance: Server<ServerToClientEvents> | null = null;

export const setAuthIoInstance = (io: Server): void => {
  ioInstance = io as Server<ServerToClientEvents>;
};

/** Room every socket joins for its session (see sockets/index.ts) */
export const sessionRoom = (sessionId: string): string => `session:${sessionId}`;

/** Disconnects every socket opened with these sessions, on every node. */
export const disconnectSessions = (sessionIds: string[]): void => {
  if (!ioInstance || sessionIds.length === 0) return;
  ioInstance.in(sessionIds.map(sessionRoom)).disconnectSockets(true);
};

// Native clients send this header and get the refresh token in the body
const isMobileClient = (req: Request): boolean => req.headers["x-client-type"] === "mobile";

const sessionMeta = (req: Request): SessionMeta => ({
  platform: isMobileClient(req) ? "mobile" : "web",
  userAgent: req.get("user-agent") ?? "",
  ip: req.ip ?? "",
});

/**
 * Sets cookies (web) and builds the body shared by signup, login and refresh.
 * `exposeRefreshToken` puts the refresh token in the body, where scripts can
 * read it. Web clients never need that: theirs stays in an httpOnly cookie.
 */
const sessionResponse = (
  res: Response,
  user: IUser,
  accessToken: string,
  refreshToken: string | null,
  exposeRefreshToken: boolean,
): Record<string, unknown> => {
  if (refreshToken) setSessionCookies(res, refreshToken);
  const data: Record<string, unknown> = { user: toSelfUser(user), accessToken };
  if (exposeRefreshToken) data.refreshToken = refreshToken;
  return data;
};

/**
 * The refresh token a request carries. One in the body wins: native apps send it
 * there, and their HTTP stack may attach an old cookie as well.
 */
const refreshTokenFrom = (req: Request): { token?: string; fromBody: boolean } => {
  const inBody: unknown = req.body?.refreshToken;
  if (typeof inBody === "string" && inBody) return { token: inBody, fromBody: true };
  return { token: req.cookies?.[REFRESH_COOKIE], fromBody: false };
};

// ─── Signup ───────────────────────────────────────────────────────────────────
export const signup = asyncHandler(async (req: Request, res: Response) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const user = await signupService(parsed.data);
  const session = await createSession(user, sessionMeta(req));
  sendVerificationEmailInBackground(user);

  res
    .status(201)
    .json(
      createApiResponse(
        201,
        "Account created successfully",
        sessionResponse(res, user, session.accessToken, session.refreshToken, isMobileClient(req)),
      ),
    );
});

// ─── Login ────────────────────────────────────────────────────────────────────
const describeWait = (seconds: number): string => {
  const [n, unit] = seconds < 60 ? [seconds, "second"] : [Math.ceil(seconds / 60), "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
};

export const login = asyncHandler(async (req: Request, res: Response) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const attempt = await beginLoginAttempt(parsed.data.email, req.ip ?? "");
  if (attempt.retryAfterMs > 0) {
    const seconds = Math.ceil(attempt.retryAfterMs / 1000);
    res.set("Retry-After", String(seconds));
    throw new ApiError(
      429,
      `Too many failed sign-in attempts. Try again in ${describeWait(seconds)}.`,
    );
  }
  const user = await loginService(parsed.data);
  await attempt.succeed();
  // Accounts from before verification existed (or whose link expired) get one now
  sendVerificationEmailInBackground(user);

  const session = await createSession(user, sessionMeta(req));

  res
    .status(200)
    .json(
      createApiResponse(
        200,
        "Login successful",
        sessionResponse(res, user, session.accessToken, session.refreshToken, isMobileClient(req)),
      ),
    );
});

// ─── Refresh Token ────────────────────────────────────────────────────────────
// Rotates the refresh token. Also how a freshly loaded web app gets its
// in-memory access token: the cookie is the only thing that survives a reload.
export const refreshToken = asyncHandler(async (req: Request, res: Response) => {
  const { token: incoming, fromBody } = refreshTokenFrom(req);

  if (!incoming) {
    clearSessionCookies(res);
    throw new ApiError(401, "Refresh token not provided");
  }

  try {
    const result = await refreshSession(incoming, sessionMeta(req), disconnectSessions);
    res.status(200).json(
      createApiResponse(
        200,
        "Tokens refreshed",
        // Only a caller that already had the token in hand gets its successor. A header
        // can't ask for it: a script on our page could send one with the cookie (S16).
        sessionResponse(res, result.user, result.accessToken, result.refreshToken, fromBody),
      ),
    );
  } catch (error) {
    // Dead session: drop the cookies so page routing stops treating us as signed in
    if (error instanceof ApiError) clearSessionCookies(res);
    throw error;
  }
});

// ─── Logout (this device) ─────────────────────────────────────────────────────
// Works without a valid access token: the refresh cookie (or body token for
// mobile) identifies the session. Always succeeds and clears cookies.
export const logout = asyncHandler(async (req: Request, res: Response) => {
  let sessionId = await verifiedSessionIdFromRefreshToken(refreshTokenFrom(req).token);

  if (!sessionId) {
    const bearer = req.get("authorization")?.replace(/^Bearer\s+/i, "");
    try {
      if (bearer) sessionId = verifyAccessToken(bearer).sid;
    } catch {
      // expired or invalid: nothing more to identify the session with
    }
  }

  if (sessionId) {
    await endSession(sessionId);
    disconnectSessions([sessionId]);
  }

  clearSessionCookies(res);
  res.status(200).json(createApiResponse(200, "Logged out successfully"));
});

// ─── Logout everywhere ────────────────────────────────────────────────────────
export const logoutAll = asyncHandler(async (req: Request, res: Response) => {
  const ended = await endAllSessions(req.user!._id.toString(), "logout_all");
  disconnectSessions(ended);
  clearSessionCookies(res);
  res
    .status(200)
    .json(createApiResponse(200, "Logged out on all devices", { sessionsEnded: ended.length }));
});

// ─── Sessions / devices ───────────────────────────────────────────────────────
export const getSessions = asyncHandler(async (req: Request, res: Response) => {
  const sessions = await listSessions(req.user!._id.toString(), req.sessionId);
  res.status(200).json(createApiResponse(200, "Sessions fetched", sessions));
});

export const deleteSession = asyncHandler(async (req: Request, res: Response) => {
  const sessionId = String(req.params.sessionId);
  if (!/^[a-f0-9]{24}$/.test(sessionId)) throw new ApiError(400, "Invalid session id");

  await revokeOwnSession(req.user!._id.toString(), sessionId);
  disconnectSessions([sessionId]);
  if (sessionId === req.sessionId) clearSessionCookies(res);

  res.status(200).json(createApiResponse(200, "Session ended"));
});

// ─── Change password ──────────────────────────────────────────────────────────
// Signs out every other device; this one stays signed in.
export const changePassword = asyncHandler(async (req: Request, res: Response) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const userId = req.user!._id.toString();
  await changePasswordService(userId, parsed.data.currentPassword, parsed.data.newPassword);
  const ended = await endAllSessions(userId, "password_change", req.sessionId);
  disconnectSessions(ended);

  res
    .status(200)
    .json(createApiResponse(200, "Password changed", { otherSessionsEnded: ended.length }));
});

// ─── Email verification ───────────────────────────────────────────────────────
// No session needed: the link may be opened in another browser or on a phone.
export const verifyEmail = asyncHandler(async (req: Request, res: Response) => {
  const parsed = verifyEmailSchema.safeParse(req.body);
  if (!parsed.success) throw new ApiError(400, "This link is invalid or has expired");

  const user = await verifyEmailService(parsed.data.token);
  res.status(200).json(createApiResponse(200, "Email verified", { user: toSelfUser(user) }));
});

export const resendVerification = asyncHandler(async (req: Request, res: Response) => {
  const result = await sendVerificationEmail(req.user!);
  if (result === "throttled") {
    throw new ApiError(
      429,
      "We've sent a few links already. Check your inbox and spam, or try again in an hour.",
    );
  }
  const verified = result === "already_verified";
  res.status(200).json(
    createApiResponse(200, verified ? "Email already verified" : "Verification email sent", {
      emailVerified: verified,
    }),
  );
});

// ─── Password reset ───────────────────────────────────────────────────────────
// The answer is the same whether or not the address has an account (S25).
export const forgotPassword = asyncHandler(async (req: Request, res: Response) => {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  requestPasswordReset(parsed.data.email);
  res
    .status(200)
    .json(
      createApiResponse(
        200,
        "If an account uses that address, we've sent it a link to reset the password.",
      ),
    );
});

// Ends every session, this browser's included: the person signs in with the new password
export const resetPassword = asyncHandler(async (req: Request, res: Response) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  await resetPasswordService(parsed.data.token, parsed.data.password);
  clearSessionCookies(res);
  res.status(200).json(createApiResponse(200, "Password reset. Sign in with your new password."));
});

// ─── Google OAuth ─────────────────────────────────────────────────────────────
// state = "<platform>.<random nonce>", mirrored in a short-lived httpOnly cookie.
// The callback only proceeds when the two match (CSRF / login-fixation guard).

type Platform = "web" | "mobile";

export const googleStart = (req: Request, res: Response, next: NextFunction): void => {
  const platform: Platform = req.query.platform === "mobile" ? "mobile" : "web";
  const state = `${platform}.${crypto.randomBytes(24).toString("base64url")}`;
  setOAuthStateCookie(res, state);
  passport.authenticate("google", {
    scope: ["profile", "email"],
    session: false,
    state,
  })(req, res, next);
};

const googleFailure = (res: Response, platform: Platform, reason: string): void => {
  const target =
    platform === "mobile"
      ? `${env.mobileAuthRedirect}?error=${encodeURIComponent(reason)}`
      : `${env.clientUrl}/login?error=${encodeURIComponent(reason)}`;
  res.redirect(target);
};

/** Rejects callbacks whose state doesn't match the cookie set by googleStart. */
export const verifyGoogleState = (req: Request, res: Response, next: NextFunction): void => {
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const expected: string | undefined = req.cookies?.[OAUTH_STATE_COOKIE];
  clearOAuthStateCookie(res);

  const platform: Platform = state.startsWith("mobile.") ? "mobile" : "web";
  const valid =
    !!expected &&
    state.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(state), Buffer.from(expected));

  if (!valid) {
    logger.warn({ ip: req.ip }, "Google OAuth callback with missing or mismatched state");
    return googleFailure(res, platform, "google_state");
  }

  res.locals.platform = platform;
  next();
};

/** Runs the Google strategy, turning its errors into a redirect instead of JSON. */
export const authenticateGoogle = (req: Request, res: Response, next: NextFunction): void => {
  passport.authenticate(
    "google",
    { session: false },
    (err: Error | null, user: IUser | false | undefined) => {
      const platform: Platform = res.locals.platform ?? "web";
      if (err || !user) {
        if (err && !(err instanceof ApiError)) logger.error({ err }, "Google OAuth failed");
        const reason =
          err instanceof ApiError && err.statusCode === 403 ? "google_unverified" : "google";
        return googleFailure(res, platform, reason);
      }
      req.user = user;
      next();
    },
  )(req, res, next);
};

export const googleCallback = asyncHandler(async (req: Request, res: Response) => {
  const user = req.user!;
  const platform: Platform = res.locals.platform ?? "web";

  if (platform === "mobile") {
    // Tokens never travel in a URL: the app swaps this one-time code for them
    const code = await createMobileAuthCode(user._id.toString());
    return res.redirect(`${env.mobileAuthRedirect}?code=${encodeURIComponent(code)}`);
  }

  const session = await createSession(user, {
    platform: "web",
    userAgent: req.get("user-agent") ?? "",
    ip: req.ip ?? "",
  });
  setSessionCookies(res, session.refreshToken);
  // The web app picks up its access token with a silent refresh on /auth/success
  res.redirect(`${env.clientUrl}/auth/success`);
});

/** Native app: trade the one-time code from the deep link for a session. */
export const googleExchange = asyncHandler(async (req: Request, res: Response) => {
  const parsed = mobileCodeSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const user = await redeemMobileAuthCode(parsed.data.code);
  const session = await createSession(user, { ...sessionMeta(req), platform: "mobile" });

  res.status(200).json(
    createApiResponse(200, "Login successful", {
      user: toSelfUser(user),
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
    }),
  );
});
