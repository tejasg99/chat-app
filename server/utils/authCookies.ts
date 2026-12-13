import type { Request, Response, CookieOptions } from "express";
import { env } from "../config/env.ts";

/** httpOnly refresh token, only ever sent to /api/auth/* */
export const REFRESH_COOKIE = "refreshToken";
export const REFRESH_COOKIE_PATH = "/api/auth";
/**
 * Non-secret "1" readable by the Next.js proxy (and client JS) on every path.
 * It's how page routing knows a session probably exists without exposing the token.
 */
export const SESSION_HINT_COOKIE = "hasSession";
/** CSRF nonce for the Google OAuth round trip */
export const OAUTH_STATE_COOKIE = "oauth_state";
export const OAUTH_STATE_PATH = "/api/auth/google";

const base: CookieOptions = {
  secure: env.cookieSecure,
  sameSite: env.cookieSameSite,
};

export const setSessionCookies = (res: Response, refreshToken: string): void => {
  const maxAge = env.refreshTokenTtlSeconds * 1000;
  res
    .cookie(REFRESH_COOKIE, refreshToken, {
      ...base,
      httpOnly: true,
      path: REFRESH_COOKIE_PATH,
      maxAge,
    })
    .cookie(SESSION_HINT_COOKIE, "1", { ...base, httpOnly: false, path: "/", maxAge });
  clearLegacyCookies(res);
};

export const clearSessionCookies = (res: Response): void => {
  res
    .clearCookie(REFRESH_COOKIE, { ...base, httpOnly: true, path: REFRESH_COOKIE_PATH })
    .clearCookie(SESSION_HINT_COOKIE, { ...base, path: "/" });
  clearLegacyCookies(res);
};

/** Before M2 both tokens lived in cookies at path "/". Remove them wherever seen. */
const clearLegacyCookies = (res: Response): void => {
  const req = res.req as Request | undefined;
  if (req?.cookies?.accessToken) res.clearCookie("accessToken", { ...base, path: "/" });
  // A path-"/" refreshToken would shadow the scoped one on /api/auth
  if (req?.headers.cookie?.match(/(?:^|;\s*)refreshToken=/g)?.length) {
    res.clearCookie(REFRESH_COOKIE, { ...base, httpOnly: true, path: "/" });
  }
};

export const setOAuthStateCookie = (res: Response, state: string): void => {
  res.cookie(OAUTH_STATE_COOKIE, state, {
    ...base,
    httpOnly: true,
    path: OAUTH_STATE_PATH,
    maxAge: 10 * 60 * 1000,
  });
};

export const clearOAuthStateCookie = (res: Response): void => {
  res.clearCookie(OAUTH_STATE_COOKIE, { ...base, httpOnly: true, path: OAUTH_STATE_PATH });
};
