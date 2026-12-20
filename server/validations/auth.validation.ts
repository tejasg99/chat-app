import { z } from "zod";

/** bcrypt only reads this many bytes: anything past it would be silently ignored */
export const PASSWORD_MAX_BYTES = 72;
export const PASSWORD_MIN_LENGTH = 10;

/**
 * A new password (sign-up, change, reset). S26: at least 10 characters and at
 * most 72 bytes, refused rather than cut. Breached passwords are refused in the
 * services (services/pwnedPassword.service.ts), which need the network.
 */
export const newPassword = z
  .string({ error: "Password is required" })
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .refine(
    (value) => Buffer.byteLength(value, "utf8") <= PASSWORD_MAX_BYTES,
    `Password is too long (at most ${PASSWORD_MAX_BYTES} bytes; fewer characters if it has emoji or accents)`,
  );

/**
 * A password being checked, not chosen. Old accounts may have 6-character or
 * 100-character passwords, which keep working until changed.
 */
const existingPassword = z
  .string({ error: "Password is required" })
  .min(1, "Password is required")
  .max(200, "Password too long");

const password = newPassword;

export const signupSchema = z.object({
  name: z
    .string({ error: "Name is required" })
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(50, "Name cannot exceed 50 characters"),
  email: z.email({ message: "Email is required" }).toLowerCase(),
  password,
});

export const loginSchema = z.object({
  email: z.string({ error: "Email is required" }).email("Invalid email format").toLowerCase(),
  password: existingPassword,
  deviceId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{20,64}$/)
    .optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: existingPassword,
  newPassword: password,
});

/** A link token from an email (base64url, 32 random bytes) */
const linkToken = z
  .string({ error: "Token is required" })
  .regex(/^[A-Za-z0-9_-]{20,100}$/, "This link is invalid or has expired");

export const verifyEmailSchema = z.object({ token: linkToken });

export const forgotPasswordSchema = z.object({
  email: z.email({ message: "Enter a valid email" }).toLowerCase(),
});

export const resetPasswordSchema = z.object({ token: linkToken, password });

export const mobileCodeSchema = z.object({
  code: z.string({ error: "Code is required" }).min(16).max(200),
  // PKCE verifier (RFC 7636: 43 to 128 unreserved characters)
  codeVerifier: z
    .string({ error: "Code verifier is required" })
    .regex(/^[A-Za-z0-9._~-]{43,128}$/, "Invalid code verifier"),
  deviceId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{20,64}$/)
    .optional(),
});

/** Native apps may name their install, for new-device alerts; browsers get a cookie */
const deviceId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{20,64}$/)
  .optional();

const sixDigits = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Enter the 6-digit code");

export const twoFactorVerifySchema = z
  .object({
    challengeToken: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/, "Sign-in timed out"),
    code: sixDigits.optional(),
    recoveryCode: z.string().trim().min(8).max(20).optional(),
    deviceId,
  })
  .refine((v) => !!v.code !== !!v.recoveryCode, {
    message: "Enter a code from your app or a recovery code",
  });

export const twoFactorCodeSchema = z.object({ code: sixDigits });

export const reauthSchema = z.object({ password: existingPassword });

export type SignupSchema = z.infer<typeof signupSchema>;
export type LoginSchema = z.infer<typeof loginSchema>;
