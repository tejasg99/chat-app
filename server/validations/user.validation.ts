import { z } from "zod";
import { PRIVACY_AUDIENCES } from "../utils/privacy.ts";
import { isTimerChoice } from "../utils/timer.ts";

// No avatar here: it changes only through the upload route, so a profile can't
// point at someone else's photo or at a tracking URL (S12, S13)
export const updateProfileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(50, "Name cannot exceed 50 characters")
    .optional(),
});

/** A disappearing-message timer: off, 24 hours, 7 days or 90 days, in seconds */
export const timerSchema = z
  .number({ error: "Choose a timer" })
  .int()
  .refine(isTimerChoice, "Choose off, 24 hours, 7 days or 90 days");

const audience = z.enum(PRIVACY_AUDIENCES, { error: "Choose everyone, contacts or nobody" });

/** Any of the settings; the rest stay as they are */
export const updatePrivacySchema = z
  .strictObject({
    lastSeen: audience,
    readReceipts: z.boolean(),
    typing: z.boolean(),
    messages: audience,
    groups: audience,
    findableByEmail: z.boolean(),
    defaultTimer: timerSchema,
  })
  .partial()
  .refine((settings) => Object.keys(settings).length > 0, "Nothing to change");

export const searchUsersSchema = z.object({
  q: z
    .string({ error: "Search query is required" })
    .trim()
    .min(2, "Search query must be at least 2 characters")
    // Room for a whole email address
    .max(254, "Search query too long"),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});

export const deleteAccountSchema = z.object({
  password: z.string().max(100).optional(),
  /** Also delete for everyone what they sent, photos included (S37) */
  deleteMessages: z.boolean().optional(),
});

/** A ban says why, for the moderation log (S33) */
export const banSchema = z.object({
  reason: z
    .string({ error: "Say why, for the moderation log" })
    .trim()
    .min(3, "Say why, for the moderation log")
    .max(500, "Keep the reason under 500 characters"),
});

export const unbanSchema = z.object({
  reason: z.string().trim().max(500, "Keep the reason under 500 characters").optional(),
});

export type UpdateProfileSchema = z.infer<typeof updateProfileSchema>;
export type SearchUsersSchema = z.infer<typeof searchUsersSchema>;
