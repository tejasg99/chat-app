import { z } from "zod";

const password = z
  .string({ error: "Password is required" })
  .min(6, "Password must be at least 6 characters")
  .max(100, "Password too long");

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
  password: z.string({ error: "Password is required" }).min(1, "Password is required"),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string({ error: "Current password is required" }).min(1),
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
});

export type SignupSchema = z.infer<typeof signupSchema>;
export type LoginSchema = z.infer<typeof loginSchema>;
