import { z } from "@/lib/zod";

// ─── Passwords ───────────────────────────────────────────────────────────────
// Matches backend: validations/auth.validation.ts (S26). The server also refuses
// passwords known from data breaches, which only it can check.

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_BYTES = 72;

/** UTF-8 length: an emoji or accented letter takes more than one byte */
export const byteLength = (value: string): number => new TextEncoder().encode(value).length;

/** Problem with a new password, or null when it's fine */
export function newPasswordProblem(value: string): string | null {
  if (value.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters`;
  if (byteLength(value) > PASSWORD_MAX_BYTES) return "That's too long. Use a shorter password";
  return null;
}

export const newPassword = z
  .string({ error: "Password is required" })
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`)
  .refine((v) => byteLength(v) <= PASSWORD_MAX_BYTES, "That's too long. Use a shorter password");

// ─── Signup ──────────────────────────────────────────────────────────────────

export const signupSchema = z.object({
  name: z
    .string({ error: "Name is required" })
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(50, "Name cannot exceed 50 characters"),
  email: z
    .email("Invalid email format")
    .toLowerCase()
    .trim(),
  password: newPassword,
});

export type SignupFormData = z.infer<typeof signupSchema>;

// ─── Login ───────────────────────────────────────────────────────────────────

export const loginSchema = z.object({
  email: z.email("Invalid email format").toLowerCase().trim(),
  password: z.string({ error: "Password is required" }).min(1, "Password is required"),
});

export type LoginFormData = z.infer<typeof loginSchema>;

// ─── Password reset ──────────────────────────────────────────────────────────

export const forgotPasswordSchema = z.object({
  email: z.email("Enter a valid email").toLowerCase().trim(),
});

export type ForgotPasswordFormData = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z
  .object({
    password: newPassword,
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, {
    path: ["confirm"],
    message: "Passwords don't match",
  });

export type ResetPasswordFormData = z.infer<typeof resetPasswordSchema>;

// ─── Two-step sign-in ────────────────────────────────────────────────────────

/** A code from an authenticator app: 6 digits (spaces allowed while typing) */
export const totpCodeSchema = z
  .string()
  .transform((v) => v.replace(/\s/g, ""))
  .pipe(z.string().regex(/^\d{6}$/, "Enter the 6-digit code"));

// ─── Update Profile ──────────────────────────────────────────────────────────

export const updateProfileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(50, "Name cannot exceed 50 characters")
    .optional(),
});

export type UpdateProfileSchema = z.infer<typeof updateProfileSchema>;

// ─── New Group Chat ───────────────────────────────────────────────────────────

export const newGroupChatSchema = z.object({
  name: z
    .string({ error: "Group name is required" })
    .trim()
    .min(2, "Group name must be at least 2 characters")
    .max(50, "Group name cannot exceed 50 characters"),
  members: z.array(z.string()).min(1, "Select at least 1 member"),
});

export type NewGroupChatSchema = z.infer<typeof newGroupChatSchema>;

// ─── Report ──────────────────────────────────────────────────────────────────

export const reportSchema = z.object({
  reason: z.enum(["spam", "harassment", "hate_speech", "inappropriate_content", "other"]),
  description: z.string().max(500).optional(),
});

export type ReportSchema = z.infer<typeof reportSchema>;
