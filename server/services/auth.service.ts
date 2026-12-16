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
import { disconnectUser } from "../sockets/realtime.ts";
import type { SignupInput, LoginInput, IUser } from "../types/index.ts";

// Sessions and tokens are created by services/session.service.ts. These
// functions only establish *who* the user is.

// ─── Signup ───────────────────────────────────────────────────────────────────

export const signupService = async (data: SignupInput): Promise<IUser> => {
  const existing = await findUserByEmail(data.email);
  if (existing) {
    throw new ApiError(409, "Email already in use");
  }
  return (await createUser(data)) as IUser;
};

// ─── Login ────────────────────────────────────────────────────────────────────

export const loginService = async (data: LoginInput): Promise<IUser> => {
  const user = await findUserByEmail(data.email, true);
  if (!user) {
    throw new ApiError(401, "Invalid credentials");
  }

  if (!user.password) {
    throw new ApiError(401, "Please use Google login for this account");
  }

  const isMatch = await bcrypt.compare(data.password, user.password);
  if (!isMatch) {
    throw new ApiError(401, "Invalid credentials");
  }

  if (user.isBlocked) {
    throw new ApiError(403, "Your account has been blocked");
  }

  return user;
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

export const createMobileAuthCode = async (userId: string): Promise<string> => {
  const code = crypto.randomBytes(32).toString("base64url");
  await redisClient.set(mobileCodeKey(code), userId, "EX", MOBILE_CODE_TTL_SECONDS);
  return code;
};

/** Returns the user for a code and burns it. Each code works once. */
export const redeemMobileAuthCode = async (code: string): Promise<IUser> => {
  const userId = await redisClient.getdel(mobileCodeKey(code));
  if (!userId) throw new ApiError(401, "Invalid or expired code");
  const user = await findUserById(userId);
  if (!user) throw new ApiError(401, "Invalid or expired code");
  if (user.isBlocked) throw new ApiError(403, "Your account has been blocked");
  return user;
};
