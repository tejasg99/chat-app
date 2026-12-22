import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import passport from "passport";
import {
  signupService,
  loginService,
  changePasswordService,
  verifyOwnPassword,
  createMobileAuthCode,
  redeemMobileAuthCode,
  savePkceChallenge,
  takePkceChallenge,
  PKCE_CHALLENGE,
} from "../services/auth.service.ts";
import {
  createSession,
  refreshSession,
  endSession,
  endAllSessions,
  listSessions,
  revokeOwnSession,
  verifiedSessionIdFromRefreshToken,
  isRecentlyAuthenticated,
} from "../services/session.service.ts";
import { findSessionById, markSessionVerified } from "../repositories/session.repository.ts";
import {
  beginTwoFactorSetup,
  enableTwoFactor,
  disableTwoFactor,
  regenerateRecoveryCodes,
  recoveryCodesLeft,
  createTwoFactorChallenge,
  completeTwoFactorChallenge,
} from "../services/twoFactor.service.ts";
import { deviceKey, noteSignInDevice } from "../services/device.service.ts";
import {
  sendVerificationEmail,
  sendVerificationEmailInBackground,
  verifyEmailService,
  requestPasswordReset,
  resetPasswordService,
  notifyTwoFactorChange,
} from "../services/accountEmail.service.ts";
import {
  signupSchema,
  loginSchema,
  changePasswordSchema,
  mobileCodeSchema,
  verifyEmailSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  twoFactorVerifySchema,
  twoFactorCodeSchema,
  reauthSchema,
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
  clearSiteData,
  setOAuthStateCookie,
  clearOAuthStateCookie,
  ensureDeviceCookie,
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

/**
 * Signs a user in once every factor checked out: creates the session, sets the
 * cookies (web) and notes the device, emailing the owner if it's a new one (S31).
 */
const startSignedInSession = async (
  req: Request,
  res: Response,
  user: IUser,
  opts: { twoFactor: boolean; platform?: SessionMeta["platform"]; deviceId?: string },
) => {
  const meta = { ...sessionMeta(req), ...(opts.platform && { platform: opts.platform }) };
  const session = await createSession(user, meta, { twoFactor: opts.twoFactor });
  const device = meta.platform === "web" ? ensureDeviceCookie(req, res) : opts.deviceId;
  noteSignInDevice(user, deviceKey(device, meta.userAgent), meta);
  return session;
};

/** Password (or Google) checked out, two-step is on: a token for the second request */
const twoFactorChallengeBody = async (user: IUser, platform: SessionMeta["platform"]) => ({
  twoFactorRequired: true,
  challengeToken: await createTwoFactorChallenge(user._id.toString(), platform),
});

/** Refuses until the person proved who they are in this session lately (S31) */
const REAUTH_REQUIRED = "reauth_required";
export const requireRecentAuth = asyncHandler(
  async (req: Request, _res: Response, next: NextFunction) => {
    if (!(await isRecentlyAuthenticated(req.sessionId))) {
      throw new ApiError(403, "Confirm it's you first", [REAUTH_REQUIRED]);
    }
    next();
  },
);

// ─── Signup ───────────────────────────────────────────────────────────────────
// The same answer whether or not the address has an account (S25). Nobody is
// signed in: the new account's verification link comes first.
export const signup = asyncHandler(async (req: Request, res: Response) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  await signupService(parsed.data);

  res
    .status(202)
    .json(
      createApiResponse(
        202,
        "Check your email. We've sent a link to finish creating your account.",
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

  if (user.twoFactorEnabled) {
    res
      .status(200)
      .json(
        createApiResponse(
          200,
          "Enter the code from your authenticator app",
          await twoFactorChallengeBody(user, sessionMeta(req).platform),
        ),
      );
    return;
  }

  const session = await startSignedInSession(req, res, user, {
    twoFactor: false,
    deviceId: parsed.data.deviceId,
  });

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
  clearSiteData(res);
  res.status(200).json(createApiResponse(200, "Logged out successfully"));
});

// ─── Logout everywhere ────────────────────────────────────────────────────────
export const logoutAll = asyncHandler(async (req: Request, res: Response) => {
  const ended = await endAllSessions(req.user!._id.toString(), "logout_all");
  disconnectSessions(ended);
  clearSessionCookies(res);
  clearSiteData(res);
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
  await revokeOwnSession(req.user!._id.toString(), sessionId);
  disconnectSessions([sessionId]);
  if (sessionId === req.sessionId) {
    clearSessionCookies(res);
    clearSiteData(res);
  }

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

// ─── Two-step sign-in ─────────────────────────────────────────────────────────

/** Second half of a sign-in with two-step on: the challenge token and a code */
export const verifyTwoFactor = asyncHandler(async (req: Request, res: Response) => {
  const parsed = twoFactorVerifySchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const { user, platform } = await completeTwoFactorChallenge(parsed.data.challengeToken, {
    code: parsed.data.code,
    recoveryCode: parsed.data.recoveryCode,
  });
  const session = await startSignedInSession(req, res, user, {
    twoFactor: true,
    platform,
    deviceId: parsed.data.deviceId,
  });

  res
    .status(200)
    .json(
      createApiResponse(
        200,
        "Login successful",
        sessionResponse(
          res,
          user,
          session.accessToken,
          session.refreshToken,
          platform === "mobile",
        ),
      ),
    );
});

export const getTwoFactorStatus = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!._id.toString();
  res.status(200).json(
    createApiResponse(200, "Two-step sign-in", {
      enabled: !!req.user!.twoFactorEnabled,
      recoveryCodesLeft: req.user!.twoFactorEnabled ? await recoveryCodesLeft(userId) : 0,
    }),
  );
});

export const startTwoFactorSetup = asyncHandler(async (req: Request, res: Response) => {
  const setup = await beginTwoFactorSetup(req.user!);
  res.status(200).json(createApiResponse(200, "Scan the code with your authenticator app", setup));
});

/** Confirms setup with a first code. This session counts as having passed two-step. */
export const confirmTwoFactorSetup = asyncHandler(async (req: Request, res: Response) => {
  const parsed = twoFactorCodeSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const recoveryCodes = await enableTwoFactor(req.user!._id.toString(), parsed.data.code);
  if (req.sessionId) await markSessionVerified(req.sessionId, { twoFactor: true });
  notifyTwoFactorChange(req.user!, true);

  res.status(200).json(createApiResponse(200, "Two-step sign-in is on", { recoveryCodes }));
});

/** Needs a fresh sign-in (requireRecentAuth). Admins can't: their tools need it. */
export const turnOffTwoFactor = asyncHandler(async (req: Request, res: Response) => {
  if (req.user!.role === "admin") {
    throw new ApiError(400, "Admins have to keep two-step sign-in on");
  }
  await disableTwoFactor(req.user!._id.toString());
  notifyTwoFactorChange(req.user!, false);
  res.status(200).json(createApiResponse(200, "Two-step sign-in is off"));
});

export const newRecoveryCodes = asyncHandler(async (req: Request, res: Response) => {
  const recoveryCodes = await regenerateRecoveryCodes(req.user!._id.toString());
  res
    .status(200)
    .json(
      createApiResponse(200, "New recovery codes. The old ones no longer work.", { recoveryCodes }),
    );
});

// ─── Confirm it's you (S31) ───────────────────────────────────────────────────
// Before deleting the account or turning two-step off. Google-only accounts go
// through Google again instead (GET /auth/google?intent=reauth).
export const reauthenticate = asyncHandler(async (req: Request, res: Response) => {
  const parsed = reauthSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const attempt = await beginLoginAttempt(req.user!.email, req.ip ?? "");
  if (attempt.retryAfterMs > 0) {
    res.set("Retry-After", String(Math.ceil(attempt.retryAfterMs / 1000)));
    throw new ApiError(429, "Too many wrong passwords. Wait a moment and try again.");
  }
  if (!(await verifyOwnPassword(req.user!._id.toString(), parsed.data.password))) {
    throw new ApiError(401, "Password is incorrect", ["wrong_password"]);
  }
  await attempt.succeed();
  await markSessionVerified(req.sessionId!, { reauth: true });
  res.status(200).json(createApiResponse(200, "Confirmed"));
});

// ─── Google OAuth ─────────────────────────────────────────────────────────────
// state = "<platform>.<intent>.<random nonce>", mirrored in a short-lived httpOnly
// cookie. The callback only proceeds when the two match (CSRF / login-fixation guard).
// intent "reauth" re-checks the signed-in person instead of signing anyone in.

type Platform = "web" | "mobile";
type Intent = "signin" | "reauth";

const parseState = (state: string): { platform: Platform; intent: Intent } => {
  const [platform, intent] = state.split(".");
  return {
    platform: platform === "mobile" ? "mobile" : "web",
    intent: intent === "reauth" ? "reauth" : "signin",
  };
};

export const googleStart = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const platform: Platform = req.query.platform === "mobile" ? "mobile" : "web";
  const intent: Intent = req.query.intent === "reauth" && platform === "web" ? "reauth" : "signin";
  const state = `${platform}.${intent}.${crypto.randomBytes(24).toString("base64url")}`;

  if (platform === "mobile") {
    // The app must start with a PKCE challenge, or its code could be used by another app (S31)
    const challenge = typeof req.query.code_challenge === "string" ? req.query.code_challenge : "";
    if (!PKCE_CHALLENGE.test(challenge) || req.query.code_challenge_method !== "S256") {
      return googleFailure(res, platform, "google_pkce");
    }
    await savePkceChallenge(state, challenge);
  }

  setOAuthStateCookie(res, state);
  passport.authenticate("google", {
    scope: ["profile", "email"],
    session: false,
    state,
    // Reauth asks Google to show the account picker rather than pass straight through
    ...(intent === "reauth" && { prompt: "select_account" }),
  })(req, res, next);
});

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

  const { platform, intent } = parseState(state);
  const valid =
    !!expected &&
    state.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(state), Buffer.from(expected));

  if (!valid) {
    logger.warn({ ip: req.ip }, "Google OAuth callback with missing or mismatched state");
    return googleFailure(res, platform, "google_state");
  }

  res.locals.platform = platform;
  res.locals.intent = intent;
  res.locals.state = state;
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

  if (res.locals.intent === "reauth") {
    // Only counts for the session this browser is signed in with, and only if
    // Google answered for the same person
    const sessionId = await verifiedSessionIdFromRefreshToken(req.cookies?.[REFRESH_COOKIE]);
    const session = sessionId ? await findSessionById(sessionId) : null;
    const ok = !!session && session.user.toString() === user._id.toString();
    if (ok) await markSessionVerified(sessionId!, { reauth: true });
    return res.redirect(`${env.clientUrl}/settings?reauth=${ok ? "done" : "failed"}`);
  }

  if (platform === "mobile") {
    const challenge = await takePkceChallenge(res.locals.state);
    if (!challenge) return googleFailure(res, platform, "google_pkce");
    // Tokens never travel in a URL: the app swaps this one-time code (and its PKCE verifier) for them
    const code = await createMobileAuthCode(user._id.toString(), challenge);
    return res.redirect(`${env.mobileAuthRedirect}?code=${encodeURIComponent(code)}`);
  }

  if (user.twoFactorEnabled) {
    // The code is entered on the sign-in page; the token rides in the fragment, never sent to a server
    const { challengeToken } = await twoFactorChallengeBody(user, "web");
    return res.redirect(`${env.clientUrl}/login#twoStep=${challengeToken}`);
  }

  const session = await startSignedInSession(req, res, user, { twoFactor: false, platform: "web" });
  setSessionCookies(res, session.refreshToken);
  // The web app picks up its access token with a silent refresh on /auth/success
  res.redirect(`${env.clientUrl}/auth/success`);
});

/** Native app: trade the one-time code from the deep link (and its PKCE verifier) for a session. */
export const googleExchange = asyncHandler(async (req: Request, res: Response) => {
  const parsed = mobileCodeSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const user = await redeemMobileAuthCode(parsed.data.code, parsed.data.codeVerifier);
  if (user.twoFactorEnabled) {
    res
      .status(200)
      .json(
        createApiResponse(
          200,
          "Enter the code from your authenticator app",
          await twoFactorChallengeBody(user, "mobile"),
        ),
      );
    return;
  }
  const session = await startSignedInSession(req, res, user, {
    twoFactor: false,
    platform: "mobile",
    deviceId: parsed.data.deviceId,
  });

  res.status(200).json(
    createApiResponse(200, "Login successful", {
      user: toSelfUser(user),
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
    }),
  );
});
