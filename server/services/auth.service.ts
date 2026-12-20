import bcrypt from "bcrypt";
import crypto from "crypto";
import { ApiError } from "../utils/ApiError.ts";
import { hashSecret } from "../utils/token.ts";
import {
  findUserByEmail,
  findUserByGoogleId,
  findUserById,
  findUserByIdWithPassword,
  createUser,
  claimAccountWithGoogle,
  linkGoogleAccount,
  setUserPassword,
} from "../repositories/auth.repository.ts";
import { userHasPassword } from "../repositories/user.repository.ts";
import { redisClient } from "../config/redis.ts";
import { endAllSessions } from "./session.service.ts";
import { assertPasswordNotBreached } from "./pwnedPassword.service.ts";
import {
  notifySignupWithExistingEmail,
  sendVerificationEmailInBackground,
} from "./accountEmail.service.ts";
import { disconnectUser } from "../sockets/realtime.ts";
import type { SignupInput, LoginInput, IUser } from "../types/index.ts";

// Sessions and tokens are created by services/session.service.ts. These
// functions only establish *who* the user is.

// ─── Enumeration resistance (S25) ─────────────────────────────────────────────
// Sign-up and sign-in do the same work and give the same answer whether or not
// an address has an account, so neither the reply nor its timing tells.

const BCRYPT_ROUNDS = 12;

/** A real bcrypt hash of nothing anyone knows, compared against when there's no password */
let dummyHash: Promise<string> | null = null;
const getDummyHash = (): Promise<string> =>
  (dummyHash ??= bcrypt.hash(crypto.randomBytes(32).toString("hex"), BCRYPT_ROUNDS));

export const LOGIN_FAILED_MESSAGE =
  "Incorrect email or password. New account? Open the link we emailed you first.";

// ─── Signup ───────────────────────────────────────────────────────────────────

/**
 * Creates the account, or tells the owner of an existing one by email. The
 * caller answers "check your email" either way and signs nobody in: the new
 * account waits for its verification link before password sign-in works.
 */
export const signupService = async (data: SignupInput): Promise<void> => {
  await assertPasswordNotBreached(data.password);

  const existing = await findUserByEmail(data.email);
  if (!existing) {
    try {
      const user = (await createUser({ ...data, pendingSignup: true })) as IUser;
      sendVerificationEmailInBackground(user);
      return;
    } catch (err) {
      // Two sign-ups for one address at once: the other one won, answer the same way
      if ((err as { code?: number }).code !== 11000) throw err;
      return;
    }
  }

  // The hash a new account would have cost, so the timing matches
  await bcrypt.hash(data.password, BCRYPT_ROUNDS);
  notifySignupWithExistingEmail(existing, await userHasPassword(existing._id.toString()));
};

// ─── Login ────────────────────────────────────────────────────────────────────

/**
 * Checks email and password. Every failure (no account, a Google-only account,
 * a wrong password, a sign-up not verified yet) gets one answer after one
 * bcrypt comparison. Only a right password learns that an account is banned.
 */
export const loginService = async (data: LoginInput): Promise<IUser> => {
  const user = await findUserByEmail(data.email, true);
  const matches = await bcrypt.compare(data.password, user?.password ?? (await getDummyHash()));

  if (!user || !user.password || !matches || (user.pendingSignup && !user.emailVerified)) {
    throw new ApiError(401, LOGIN_FAILED_MESSAGE);
  }

  if (user.isBlocked) {
    throw new ApiError(403, "Your account has been blocked");
  }

  return user;
};

/** Re-checks the signed-in user's password before a sensitive change (S31) */
export const verifyOwnPassword = async (userId: string, password: string): Promise<boolean> => {
  const user = await findUserByIdWithPassword(userId);
  const matches = await bcrypt.compare(password, user?.password ?? (await getDummyHash()));
  return !!user?.password && matches;
};

// ─── Change password ──────────────────────────────────────────────────────────

export const changePasswordService = async (
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> => {
  const user = await findUserByIdWithPassword(userId);
  if (!user) throw new ApiError(404, "User not found");
  if (!user.password) {
    throw new ApiError(400, "This account signs in with Google and has no password");
  }
  if (!(await bcrypt.compare(currentPassword, user.password))) {
    throw new ApiError(401, "Current password is incorrect");
  }
  if (currentPassword === newPassword) {
    throw new ApiError(400, "New password must be different");
  }
  await assertPasswordNotBreached(newPassword);
  await setUserPassword(userId, newPassword);
};

// ─── Google OAuth ─────────────────────────────────────────────────────────────

export interface GoogleProfileInput {
  googleId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatar?: string;
}

/**
 * Links a Google login to an account whose email nobody had verified. Whoever
 * signed up may not own the address, so their way in goes first: the password
 * is removed and every session and socket ends (S11). The real owner keeps
 * Google sign-in.
 */
const claimUnverifiedAccount = async (userId: string, googleId: string): Promise<IUser | null> => {
  const user = await claimAccountWithGoogle(userId, googleId);
  await endAllSessions(userId, "google_claim");
  disconnectUser(userId);
  return user;
};

/**
 * Finds or creates the user for a Google profile. An existing email account is
 * only linked when Google says the address is verified, so nobody can take
 * over an account by creating a Google login with an unverified copy of its email.
 */
export const googleAuthService = async (profile: GoogleProfileInput): Promise<IUser> => {
  let user = await findUserByGoogleId(profile.googleId);

  // Linked before S11 was fixed: whoever set the password may still have it.
  // Runs once per account, on its next Google sign-in.
  if (user && !user.emailVerified && (await userHasPassword(user._id.toString()))) {
    user = await claimUnverifiedAccount(user._id.toString(), profile.googleId);
  }

  if (!user) {
    if (!profile.emailVerified) {
      throw new ApiError(403, "Your Google email address is not verified");
    }

    const byEmail = await findUserByEmail(profile.email);
    if (!byEmail) {
      user = (await createUser({
        name: profile.name,
        email: profile.email,
        googleId: profile.googleId,
        avatar: profile.avatar,
        emailVerified: true,
      })) as IUser;
    } else if (byEmail.googleId && byEmail.googleId !== profile.googleId) {
      throw new ApiError(409, "This email is linked to a different Google account");
    } else if (byEmail.isBlocked) {
      throw new ApiError(403, "Your account has been blocked");
    } else {
      const link = byEmail.emailVerified ? linkGoogleAccount : claimUnverifiedAccount;
      user = await link(byEmail._id.toString(), profile.googleId);
    }
  }

  if (!user) throw new ApiError(500, "Google sign-in failed");
  if (user.isBlocked) throw new ApiError(403, "Your account has been blocked");
  return user;
};

// ─── Mobile one-time codes ────────────────────────────────────────────────────
// After Google sign-in the native app gets a short-lived code in its deep link
// instead of tokens, then trades it for a session with POST /auth/google/exchange.

const MOBILE_CODE_TTL_SECONDS = 60;
const mobileCodeKey = (code: string) => `oauth:code:${hashSecret(code)}`;

// PKCE (RFC 7636, S31): the app sends a hash of a secret it keeps when it starts
// sign-in, and the secret itself with the code. Another app that registered the
// same link scheme and caught the code can't use it without that secret.

/** A base64url SHA-256, 43 characters: the only challenge method accepted (S256) */
export const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const pkceStateKey = (state: string) => `oauth:pkce:${hashSecret(state)}`;

/** Remembers the app's PKCE challenge for the duration of the Google round trip */
export const savePkceChallenge = async (state: string, challenge: string): Promise<void> => {
  await redisClient.set(pkceStateKey(state), challenge, "EX", 10 * 60);
};

export const takePkceChallenge = async (state: string): Promise<string | null> =>
  redisClient.getdel(pkceStateKey(state));

export const createMobileAuthCode = async (userId: string, challenge: string): Promise<string> => {
  const code = crypto.randomBytes(32).toString("base64url");
  await redisClient.set(
    mobileCodeKey(code),
    JSON.stringify({ userId, challenge }),
    "EX",
    MOBILE_CODE_TTL_SECONDS,
  );
  return code;
};

/** Returns the user for a code and burns it. Each code works once, and only with its verifier. */
export const redeemMobileAuthCode = async (code: string, verifier: string): Promise<IUser> => {
  const raw = await redisClient.getdel(mobileCodeKey(code));
  if (!raw) throw new ApiError(401, "Invalid or expired code");
  const { userId, challenge } = JSON.parse(raw) as { userId: string; challenge: string };
  const expected = crypto.createHash("sha256").update(verifier).digest("base64url");
  if (
    expected.length !== challenge.length ||
    !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(challenge))
  ) {
    throw new ApiError(401, "Invalid or expired code");
  }
  const user = await findUserById(userId);
  if (!user) throw new ApiError(401, "Invalid or expired code");
  if (user.isBlocked) throw new ApiError(403, "Your account has been blocked");
  return user;
};
