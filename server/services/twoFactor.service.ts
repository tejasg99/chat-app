import crypto from "crypto";
import QRCode from "qrcode";
import { User } from "../models/user.model.ts";
import { redisClient } from "../config/redis.ts";
import { ApiError } from "../utils/ApiError.ts";
import { hashSecret, randomSecret } from "../utils/token.ts";
import { openSecret, sealSecret } from "../utils/secretBox.ts";
import { generateTotpSecret, matchTotpStep, otpauthUri } from "../utils/totp.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import type { IUser, SessionMeta } from "../types/index.ts";

/*
 * Two-step sign-in (Milestone 11): a code from an authenticator app (TOTP) after
 * the password or Google, with single-use recovery codes for a lost phone.
 * Optional for users, required for admin tools (middlewares/admin.middleware.ts).
 *
 * Sign-in with two-step on happens in two requests. The first proves the password
 * (or Google) and gets a challenge token instead of a session; the second sends
 * the token with a code. A challenge lives 5 minutes and takes 5 wrong codes.
 */

const ISSUER = "Chat2Vent";
export const RECOVERY_CODE_COUNT = 10;
const SETUP_TTL_MS = 15 * 60 * 1000;
export const CHALLENGE_TTL_SECONDS = 5 * 60;
export const CHALLENGE_MAX_ATTEMPTS = 5;

interface TwoFactorDoc {
  twoFactorEnabled?: boolean;
  twoFactor?: {
    secret?: string;
    pendingSecret?: string;
    pendingAt?: Date;
    lastUsedStep?: number;
    recoveryCodes?: string[];
  };
}

const loadTwoFactor = async (userId: string): Promise<TwoFactorDoc | null> =>
  User.findById(userId).select("+twoFactor twoFactorEnabled").lean<TwoFactorDoc>().exec();

// ─── Recovery codes ───────────────────────────────────────────────────────────

const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** "k7m2p-9xq4r": 10 characters from an alphabet without look-alikes (≈49 bits) */
const newRecoveryCode = (): string => {
  const chars = Array.from(
    crypto.randomBytes(10),
    (b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length],
  ).join("");
  return `${chars.slice(0, 5)}-${chars.slice(5)}`;
};

/** Case, spaces and the dash don't matter when someone types a code back */
const normaliseRecoveryCode = (code: string): string =>
  code.toLowerCase().replace(/[^a-z0-9]/g, "");

const hashRecoveryCode = (code: string): string =>
  hashSecret(`recovery:${normaliseRecoveryCode(code)}`);

const newRecoveryCodes = (): { codes: string[]; hashes: string[] } => {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  return { codes, hashes: codes.map(hashRecoveryCode) };
};

// ─── Setup ────────────────────────────────────────────────────────────────────

export interface TwoFactorSetup {
  /** base32, for typing into an app by hand */
  secret: string;
  otpauthUri: string;
  /** SVG data URL of the QR code for otpauthUri */
  qrCode: string;
}

/** Starts setup: a new secret, kept aside until a first code from it confirms it. */
export const beginTwoFactorSetup = async (user: IUser): Promise<TwoFactorSetup> => {
  const current = await loadTwoFactor(user._id.toString());
  if (current?.twoFactorEnabled) throw new ApiError(400, "Two-step sign-in is already on");

  const secret = generateTotpSecret();
  await User.updateOne(
    { _id: user._id },
    { $set: { "twoFactor.pendingSecret": sealSecret(secret), "twoFactor.pendingAt": new Date() } },
  ).exec();

  const uri = otpauthUri(secret, user.email, ISSUER);
  const svg = await QRCode.toString(uri, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return {
    secret,
    otpauthUri: uri,
    qrCode: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
  };
};

/** Turns two-step on once a code from the new secret checks out. Returns the recovery codes, shown once. */
export const enableTwoFactor = async (userId: string, code: string): Promise<string[]> => {
  const doc = await loadTwoFactor(userId);
  if (doc?.twoFactorEnabled) throw new ApiError(400, "Two-step sign-in is already on");
  const pending = doc?.twoFactor?.pendingSecret;
  const pendingAt = doc?.twoFactor?.pendingAt?.getTime() ?? 0;
  if (!pending || Date.now() - pendingAt > SETUP_TTL_MS) {
    throw new ApiError(400, "Setup timed out. Start again to get a new QR code.");
  }

  const step = matchTotpStep(openSecret(pending), code);
  if (step === null)
    throw new ApiError(400, "That code isn't right. Check the time on your phone and try again.");

  const { codes, hashes } = newRecoveryCodes();
  const res = await User.updateOne(
    { _id: userId, twoFactorEnabled: { $ne: true }, "twoFactor.pendingSecret": pending },
    {
      $set: {
        twoFactorEnabled: true,
        twoFactor: {
          secret: pending,
          lastUsedStep: step,
          recoveryCodes: hashes,
          enabledAt: new Date(),
        },
      },
    },
  ).exec();
  if (res.modifiedCount === 0)
    throw new ApiError(409, "Two-step sign-in changed meanwhile. Reload and try again.");
  return codes;
};

export const disableTwoFactor = async (userId: string): Promise<void> => {
  await User.updateOne(
    { _id: userId },
    { $set: { twoFactorEnabled: false }, $unset: { twoFactor: 1 } },
  ).exec();
};

export const regenerateRecoveryCodes = async (userId: string): Promise<string[]> => {
  const { codes, hashes } = newRecoveryCodes();
  const res = await User.updateOne(
    { _id: userId, twoFactorEnabled: true },
    { $set: { "twoFactor.recoveryCodes": hashes } },
  ).exec();
  if (res.matchedCount === 0) throw new ApiError(400, "Two-step sign-in is off");
  return codes;
};

export const recoveryCodesLeft = async (userId: string): Promise<number> =>
  (await loadTwoFactor(userId))?.twoFactor?.recoveryCodes?.length ?? 0;

// ─── Checking a code ──────────────────────────────────────────────────────────

export interface SecondFactor {
  code?: string;
  recoveryCode?: string;
}

/**
 * True when the code (or an unused recovery code) is right. Spends it: an
 * authenticator code can't be used again, nor can an earlier one from the window.
 */
export const checkSecondFactor = async (userId: string, factor: SecondFactor): Promise<boolean> => {
  const doc = await loadTwoFactor(userId);
  const secret = doc?.twoFactorEnabled ? doc.twoFactor?.secret : undefined;
  if (!secret) return false;

  if (factor.recoveryCode) {
    const hash = hashRecoveryCode(factor.recoveryCode);
    const res = await User.updateOne(
      { _id: userId, "twoFactor.recoveryCodes": hash },
      { $pull: { "twoFactor.recoveryCodes": hash } },
    ).exec();
    return res.modifiedCount === 1;
  }

  if (!factor.code) return false;
  const step = matchTotpStep(openSecret(secret), factor.code);
  if (step === null) return false;
  // Only a step later than the last one used, in one write, so two requests can't share a code
  const res = await User.updateOne(
    {
      _id: userId,
      $or: [
        { "twoFactor.lastUsedStep": { $lt: step } },
        { "twoFactor.lastUsedStep": { $exists: false } },
      ],
    },
    { $set: { "twoFactor.lastUsedStep": step } },
  ).exec();
  return res.modifiedCount === 1;
};

// ─── Sign-in challenges ───────────────────────────────────────────────────────

interface Challenge {
  userId: string;
  platform: SessionMeta["platform"];
}

const challengeKey = (token: string) => `2fa:challenge:${hashSecret(token)}`;

/** After the password (or Google) checked out: a token to send back with the code */
export const createTwoFactorChallenge = async (
  userId: string,
  platform: SessionMeta["platform"],
): Promise<string> => {
  const token = randomSecret();
  const value: Challenge = { userId, platform };
  await redisClient.set(challengeKey(token), JSON.stringify(value), "EX", CHALLENGE_TTL_SECONDS);
  return token;
};

/**
 * Finishes a two-step sign-in. Returns the user when the code is right and burns
 * the challenge; a wrong code uses up one of its attempts.
 */
export const completeTwoFactorChallenge = async (
  token: string,
  factor: SecondFactor,
): Promise<{ user: IUser; platform: SessionMeta["platform"] }> => {
  const expired = new ApiError(401, "Sign-in timed out. Start again with your password.");
  const key = challengeKey(token);
  const raw = await redisClient.get(key);
  if (!raw) throw expired;
  const challenge = JSON.parse(raw) as Challenge;

  // Count the attempt first, so parallel guesses can't all get through
  const attempts = await redisClient.hincrby(`${key}:attempts`, "n", 1);
  if (attempts === 1) await redisClient.expire(`${key}:attempts`, CHALLENGE_TTL_SECONDS);
  if (attempts > CHALLENGE_MAX_ATTEMPTS) {
    await redisClient.del(key, `${key}:attempts`);
    throw new ApiError(429, "Too many wrong codes. Start again with your password.");
  }

  if (!(await checkSecondFactor(challenge.userId, factor))) {
    throw new ApiError(
      401,
      factor.recoveryCode ? "That recovery code isn't valid" : "That code isn't right",
    );
  }

  // One use: a second request with the same token finds nothing
  if ((await redisClient.del(key)) === 0) throw expired;
  await redisClient.del(`${key}:attempts`);

  const user = await findUserById(challenge.userId);
  if (!user) throw expired;
  if (user.isBlocked) throw new ApiError(403, "Your account has been blocked");
  return { user, platform: challenge.platform };
};
