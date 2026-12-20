import { Types } from "mongoose";
import { env } from "../config/env.ts";
import { AuthToken, type AuthTokenPurpose } from "../models/authToken.model.ts";
import { redisClient } from "../config/redis.ts";
import {
  findUserByEmail,
  findUserById,
  markEmailVerified,
  setUserPassword,
} from "../repositories/auth.repository.ts";
import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";
import { hashSecret, randomSecret } from "../utils/token.ts";
import { disconnectUser } from "../sockets/realtime.ts";
import { sendMail } from "./mail.service.ts";
import { assertPasswordNotBreached } from "./pwnedPassword.service.ts";
import { endAllSessions } from "./session.service.ts";
import type { IUser } from "../types/index.ts";

/*
 * Email verification and password reset (Milestone 11, S11). Both send a link
 * holding a random token; the database keeps only its hash. A token works once,
 * for the address it was sent to, until it expires.
 *
 * The token travels in the URL fragment (#token=...), which browsers never send
 * to a server, so it can't end up in the web host's request logs or a Referer.
 */

const HOUR_MS = 60 * 60 * 1000;
const LIFETIME_MS: Record<AuthTokenPurpose, number> = {
  verify_email: 24 * HOUR_MS,
  reset_password: 30 * 60 * 1000,
};
/** Links of one kind an account can be sent per hour, so nobody can flood an inbox */
export const MAX_LINKS_PER_HOUR = 3;

const PATH: Record<AuthTokenPurpose, string> = {
  verify_email: "/verify-email",
  reset_password: "/reset-password",
};

const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

const linksSentLastHour = (userId: Types.ObjectId | string, purpose: AuthTokenPurpose) =>
  AuthToken.countDocuments({
    user: userId,
    purpose,
    createdAt: { $gt: new Date(Date.now() - HOUR_MS) },
  });

/** Stores a new token and returns the link carrying it */
const issueLink = async (user: IUser, purpose: AuthTokenPurpose): Promise<string> => {
  const token = randomSecret();
  await AuthToken.create({
    user: user._id,
    purpose,
    tokenHash: hashSecret(token),
    email: user.email,
    expiresAt: new Date(Date.now() + LIFETIME_MS[purpose]),
  });
  return `${env.clientUrl}${PATH[purpose]}#token=${token}`;
};

/**
 * Burns a token and returns its account. Null when the token is unknown, used,
 * expired, or was sent to an address the account no longer has.
 */
const redeem = async (token: string, purpose: AuthTokenPurpose): Promise<IUser | null> => {
  const record = await AuthToken.findOneAndDelete({
    tokenHash: hashSecret(token),
    purpose,
    expiresAt: { $gt: new Date() },
  }).lean();
  if (!record) return null;
  const user = await findUserById(record.user.toString());
  if (!user || user.isBlocked || user.email !== record.email) return null;
  return user;
};

// ─── Email verification ───────────────────────────────────────────────────────

const verificationMail = (user: IUser, link: string) => ({
  to: user.email,
  toName: user.name,
  subject: "Verify your email for Chat2Vent",
  text: [
    `Hi ${user.name},`,
    "",
    "Open this link to confirm this is your email address:",
    link,
    "",
    "It works once and expires in 24 hours. If you didn't create a Chat2Vent account, ignore this email.",
  ].join("\n"),
  html: `<p>Hi ${escapeHtml(user.name)},</p>
<p>Confirm this is your email address:</p>
<p><a href="${link}">Verify my email</a></p>
<p>The link works once and expires in 24 hours. If you didn't create a Chat2Vent account, ignore this email.</p>`,
});

export type VerificationSendResult = "sent" | "already_verified" | "throttled";

/**
 * Sends a verification link to the account's address, unless it's verified
 * already or got MAX_LINKS_PER_HOUR in the last hour.
 */
export const sendVerificationEmail = async (user: IUser): Promise<VerificationSendResult> => {
  if (user.emailVerified) return "already_verified";
  if ((await linksSentLastHour(user._id, "verify_email")) >= MAX_LINKS_PER_HOUR) {
    return "throttled";
  }
  await sendMail(verificationMail(user, await issueLink(user, "verify_email")));
  return "sent";
};

/**
 * For sign-up and sign-in: sends the link in the background, so the response
 * doesn't wait on the mail provider (or reveal anything by its timing).
 */
export const sendVerificationEmailInBackground = (user: IUser): void => {
  if (user.emailVerified) return;
  sendVerificationEmail(user).catch((err) =>
    logger.error({ err, userId: user._id.toString() }, "Couldn't send verification email"),
  );
};

/** Marks the address verified. Throws 400 for a bad, used or expired link. */
export const verifyEmailService = async (token: string): Promise<IUser> => {
  const user = await redeem(token, "verify_email");
  if (!user) throw new ApiError(400, "This link is invalid or has expired");
  await markEmailVerified(user._id.toString());
  await AuthToken.deleteMany({ user: user._id, purpose: "verify_email" }).exec();
  return { ...user, emailVerified: true, pendingSignup: undefined } as IUser;
};

// ─── Password reset ───────────────────────────────────────────────────────────

const resetMail = (user: IUser, link: string) => ({
  to: user.email,
  toName: user.name,
  subject: "Reset your Chat2Vent password",
  text: [
    `Hi ${user.name},`,
    "",
    "Someone asked to reset the password for this account. To choose a new one, open:",
    link,
    "",
    "The link works once and expires in 30 minutes. Resetting signs you out everywhere.",
    "If it wasn't you, ignore this email: your password stays as it is.",
  ].join("\n"),
  html: `<p>Hi ${escapeHtml(user.name)},</p>
<p>Someone asked to reset the password for this account.</p>
<p><a href="${link}">Choose a new password</a></p>
<p>The link works once and expires in 30 minutes. Resetting signs you out everywhere.<br>
If it wasn't you, ignore this email: your password stays as it is.</p>`,
});

/**
 * Sends a reset link if the address belongs to an active account. The caller
 * answers the same way whatever happens here, so it runs in the background:
 * the response time doesn't say whether an email went out either.
 */
export const requestPasswordReset = (email: string): void => {
  const run = async () => {
    const user = await findUserByEmail(email);
    if (!user || user.isBlocked) return;
    if ((await linksSentLastHour(user._id, "reset_password")) >= MAX_LINKS_PER_HOUR) return;
    await sendMail(resetMail(user, await issueLink(user, "reset_password")));
  };
  run().catch((err) => logger.error({ err }, "Couldn't send password reset email"));
};

/**
 * Sets a new password from a reset link and ends every session. Following the
 * link proves the person owns the address, so it also counts as verifying it.
 */
export const resetPasswordService = async (token: string, password: string): Promise<void> => {
  // Before the token is spent, so a refused password doesn't cost the link
  await assertPasswordNotBreached(password);
  const user = await redeem(token, "reset_password");
  if (!user) throw new ApiError(400, "This link is invalid or has expired");
  const userId = user._id.toString();

  await setUserPassword(userId, password);
  await markEmailVerified(userId);
  await AuthToken.deleteMany({ user: userId }).exec();
  await endAllSessions(userId, "password_reset");
  disconnectUser(userId);
};

// ─── Notices (no link to follow) ──────────────────────────────────────────────

/** At most this many notices of one kind per account per hour */
const MAX_NOTICES_PER_HOUR = 3;

/** True when another notice of this kind may go out (counted in Redis; allowed if it's down) */
const noticeAllowed = async (kind: string, userId: string): Promise<boolean> => {
  try {
    const key = `mail:notice:${kind}:${userId}`;
    const count = await redisClient.incr(key);
    if (count === 1) await redisClient.expire(key, 60 * 60);
    return count <= MAX_NOTICES_PER_HOUR;
  } catch {
    return true;
  }
};

const notice = (user: IUser, subject: string, paragraphs: string[]) => ({
  to: user.email,
  toName: user.name,
  subject,
  text: [`Hi ${user.name},`, "", ...paragraphs.flatMap((p) => [p, ""])].join("\n").trim(),
  html: [`<p>Hi ${escapeHtml(user.name)},</p>`, ...paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`)]
    .join("\n")
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>'),
});

/** Sends a notice in the background; failures are logged, never shown to the requester */
const sendNotice = (kind: string, user: IUser, subject: string, paragraphs: string[]): void => {
  const run = async () => {
    if (!(await noticeAllowed(kind, user._id.toString()))) return;
    await sendMail(notice(user, subject, paragraphs));
  };
  run().catch((err) =>
    logger.error({ err, userId: user._id.toString(), kind }, "Couldn't send account notice"),
  );
};

/**
 * Someone signed up with an address that already has an account. The sign-up
 * answer doesn't say so (S25); the owner hears about it here instead. An
 * account still waiting for its first verification gets a fresh link instead.
 */
export const notifySignupWithExistingEmail = (user: IUser, hasPassword: boolean): void => {
  if (user.isBlocked) return;
  if (user.pendingSignup && !user.emailVerified) {
    sendVerificationEmailInBackground(user);
    return;
  }
  sendNotice("signup_existing", user, "You already have a Chat2Vent account", [
    "Someone tried to create a Chat2Vent account with this email address, but it already has one.",
    hasPassword
      ? `If it was you, sign in at ${env.clientUrl}/login. Forgot your password? Reset it at ${env.clientUrl}/forgot-password`
      : `If it was you, sign in with Google at ${env.clientUrl}/login`,
    "If it wasn't you, you don't need to do anything: nobody got into your account.",
  ]);
};

/** A sign-in from a browser or device this account hadn't used before (S31) */
export const notifyNewSignIn = (
  user: IUser,
  details: { device: string; ip: string; at: Date },
): void => {
  sendNotice("new_device", user, "New sign-in to your Chat2Vent account", [
    `Your account was just signed in to from ${details.device}${details.ip ? ` (IP address ${details.ip})` : ""}, on ${details.at.toUTCString()}.`,
    `If this was you, there's nothing to do. If it wasn't, reset your password at ${env.clientUrl}/forgot-password and sign out the devices you don't know in Settings.`,
  ]);
};

/** Two-step sign-in was turned on or off (S31) */
export const notifyTwoFactorChange = (user: IUser, enabled: boolean): void => {
  sendNotice(
    "two_factor",
    user,
    enabled ? "Two-step sign-in is on" : "Two-step sign-in was turned off",
    enabled
      ? [
          "Two-step sign-in is now on for your Chat2Vent account. Signing in will ask for a code from your authenticator app.",
          "Keep your recovery codes somewhere safe: they're the way in if you lose your phone.",
        ]
      : [
          "Two-step sign-in was just turned off for your Chat2Vent account.",
          `If it wasn't you, reset your password at ${env.clientUrl}/forgot-password and turn it back on in Settings.`,
        ],
  );
};
