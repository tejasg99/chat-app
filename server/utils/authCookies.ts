import crypto from "crypto";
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
/** Random id for this browser, so a sign-in from a new one can be told apart (S31) */
export const DEVICE_COOKIE = "deviceId";
const DEVICE_COOKIE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;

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

/**
 * On sign-out, has the browser drop what this site kept on the device: drafts, and
 * cached pages and photos (S34). Not cookies: that would also forget the device id,
 * and the next sign-in here would send a "new device" email. The web app keeps the
 * theme and other device settings by writing them back (client/lib/auth.ts).
 */
export const clearSiteData = (res: Response): void => {
  res.set("Clear-Site-Data", '"cache", "storage"');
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

/** Sets the device cookie when the browser has none; returns the id in use */
export const ensureDeviceCookie = (req: Request, res: Response): string => {
  const existing: unknown = req.cookies?.[DEVICE_COOKIE];
  if (typeof existing === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(existing)) return existing;
  const id = crypto.randomBytes(24).toString("base64url");
  res.cookie(DEVICE_COOKIE, id, {
    ...base,
    httpOnly: true,
    path: REFRESH_COOKIE_PATH,
    maxAge: DEVICE_COOKIE_MAX_AGE_MS,
  });
  return id;
};
