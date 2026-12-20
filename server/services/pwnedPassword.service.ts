import crypto from "crypto";
import { env } from "../config/env.ts";
import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";

/*
 * Refuses passwords that appear in known data breaches (S26), using Have I Been
 * Pwned's k-anonymity range API: only the first 5 hex characters of the
 * password's SHA-1 are sent, and the match happens here. The request asks for
 * padding, so the response size doesn't hint at the prefix either.
 *
 * If the API can't be reached the password is allowed and the failure logged:
 * a third-party outage shouldn't stop people signing up or resetting.
 */

const RANGE_URL = "https://api.pwnedpasswords.com/range/";
const TIMEOUT_MS = 3_000;

export const BREACHED_PASSWORD_MESSAGE =
  "This password has appeared in a data breach, so it's easy to guess. Choose a different one.";

/** How often the password was seen in breaches: 0 when never, or when the check is off or fails. */
export const breachCount = async (password: string): Promise<number> => {
  if (!env.pwnedPasswordsCheck) return 0;
  const sha1 = crypto.createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);

  try {
    const res = await fetch(`${RANGE_URL}${prefix}`, {
      headers: { "Add-Padding": "true", "User-Agent": "chat2vent-password-check" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    for (const line of (await res.text()).split("\n")) {
      const [hashSuffix, count] = line.trim().split(":");
      // Padding entries have a count of 0
      if (hashSuffix === suffix) return Number(count) || 0;
    }
    return 0;
  } catch (err) {
    logger.warn({ err }, "Breached-password check unavailable, allowing the password");
    return 0;
  }
};

/** Throws 422 when the password is known from a breach (a bad value, like a too-short one). */
export const assertPasswordNotBreached = async (password: string): Promise<void> => {
  if ((await breachCount(password)) > 0) throw new ApiError(422, BREACHED_PASSWORD_MESSAGE);
};
