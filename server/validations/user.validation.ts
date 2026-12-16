import { z } from "zod";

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

export const searchUsersSchema = z.object({
  q: z
    .string({ error: "Search query is required" })
    .trim()
    .min(2, "Search query must be at least 2 characters")
    .max(50, "Search query too long"),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});

export const deleteAccountSchema = z.object({
  password: z.string().max(100).optional(),
});

export type UpdateProfileSchema = z.infer<typeof updateProfileSchema>;
export type SearchUsersSchema = z.infer<typeof searchUsersSchema>;
