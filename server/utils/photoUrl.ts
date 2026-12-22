import crypto from "crypto";
import { env } from "../config/env.ts";

/*
 * Links to message photos (S18). An <img> can't send an access token, so the link
 * itself says who it was made for and until when, signed so neither can be changed.
 * The signature is only the first check: services/photo.service.ts looks up whether
 * that person may still see the message each time the link is used.
 */

/** "report": an admin looking at a reported message. "member": everyone else. */
export type PhotoScope = "member" | "report";

export interface PhotoLink {
  messageId: string;
  viewerId: string;
  scope: PhotoScope;
}

const WINDOW_S = 15 * 60;

const key = (): Buffer =>
  Buffer.from(crypto.hkdfSync("sha256", env.jwtAccessSecret, "chat2vent", "photo-links", 32));

const sign = ({ messageId, viewerId, scope }: PhotoLink, exp: number): string =>
  crypto
    .createHmac("sha256", key())
    .update([messageId, viewerId, scope, exp].join("."))
    .digest("base64url");

/**
 * A link that works for 15 to 30 minutes. The end falls on a quarter hour, so asking
 * again soon gives the same link and the browser's copy of the photo stays usable.
 */
export const photoUrl = (link: PhotoLink, now = Date.now()): string => {
  const exp = (Math.floor(now / 1000 / WINDOW_S) + 2) * WINDOW_S;
  const query = new URLSearchParams({
    v: link.viewerId,
    e: String(exp),
    ...(link.scope === "report" && { r: "1" }),
    s: sign(link, exp),
  });
  return `/api/photos/${link.messageId}?${query}`;
};

/** Who a link was made for, or null if it has expired or wasn't made by us. */
export const readPhotoUrl = (
  messageId: string,
  query: Record<string, unknown>,
  now = Date.now(),
): PhotoLink | null => {
  const { v, e, r, s } = query;
  if (typeof v !== "string" || typeof e !== "string" || typeof s !== "string") return null;
  if (!/^\d{1,12}$/.test(e) || Number(e) * 1000 <= now) return null;
  const link: PhotoLink = { messageId, viewerId: v, scope: r === "1" ? "report" : "member" };
  const expected = Buffer.from(sign(link, Number(e)));
  const given = Buffer.from(s);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected) ? link : null;
};
