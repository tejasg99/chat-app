import { z } from "zod";
import { objectIdSchema } from "../utils/objectId.ts";
import { timerSchema } from "./user.validation.ts";

export const createDirectChatSchema = z.object({
  targetUserId: objectIdSchema,
});

const groupName = z
  .string({ error: "Group name is required" })
  .trim()
  .min(2, "Group name must be at least 2 characters")
  .max(100, "Group name cannot exceed 100 characters");

const groupMembers = z
  .array(objectIdSchema)
  .min(2, "A group must have at least 2 other members")
  .max(49, "A group cannot exceed 50 members");

export const createGroupChatSchema = z
  .object({
    name: groupName.optional(),
    members: groupMembers,
    hideHistory: z.boolean().optional(),
    encrypted: z.boolean().default(false),
  })
  .superRefine(({ name, encrypted }, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message, path: ["name"] });
    if (!encrypted && name === undefined) fail("Group name is required");
    // It stays between the members (M16): one that's sent along is a client's mistake
    if (encrypted && name !== undefined) fail("An encrypted group's name isn't sent");
  });

export const updateGroupSchema = z
  .object({ name: groupName.optional(), hideHistory: z.boolean().optional() })
  .refine((s) => s.name !== undefined || s.hideHistory !== undefined, "Group name is required");

export const addMembersSchema = z.object({
  members: z
    .array(objectIdSchema, { error: "Members array is required" })
    .min(1, "Members array is required")
    .max(49, "A group cannot exceed 50 members"),
});

/** Id a client makes up for a message it sends, so retries don't duplicate it */
export const clientIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Invalid client id");

const messageContent = z
  .string({ error: "Message content is required" })
  .trim()
  .min(1, "Message cannot be empty")
  .max(5000, "Message cannot exceed 5000 characters");

/** Base64 of 32 bytes */
export const base64Of32 = z.string().regex(/^[A-Za-z0-9+/]{43}=$/, "Invalid encrypted message");

/**
 * Megolm ciphertext as the library writes it. Kept as text, written out again with the
 * known fields only. 50,000 characters fit 5000 of any alphabet and stay under the
 * socket's 64 KB.
 */
const megolm = z.object({
  algorithm: z.literal("m.megolm.v1.aes-sha2"),
  ciphertext: z.string().regex(/^[A-Za-z0-9+/]+=*$/),
  session_id: z.string().regex(/^[A-Za-z0-9+/]{1,100}=*$/),
  sender_key: z
    .string()
    .regex(/^[A-Za-z0-9+/]{1,100}=*$/)
    .optional(),
  device_id: z
    .string()
    .regex(/^[A-Za-z0-9+/-]{1,64}=*$/)
    .optional(),
});
export const ciphertext = z
  .string({ error: "Invalid encrypted message" })
  .max(50_000, "That message is too long to encrypt")
  .transform((text, ctx) => {
    try {
      return JSON.stringify(megolm.parse(JSON.parse(text)));
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid encrypted message" });
      return z.NEVER;
    }
  });
const encryptedBody = z.object({ ciphertext, commitment: base64Of32 });

/** Either readable text or an encrypted message, never both or neither */
const needsBody = (
  value: { content?: string; encrypted?: unknown; clientId?: string },
  ctx: z.RefinementCtx,
) => {
  const fail = (message: string, path: string) =>
    ctx.addIssue({ code: "custom", message, path: [path] });
  if (value.encrypted && value.content !== undefined) fail("Send text or ciphertext", "content");
  if (!value.encrypted && value.content === undefined)
    fail("Message content is required", "content");
};
const needsClientId = (value: { encrypted?: unknown; clientId?: string }, ctx: z.RefinementCtx) => {
  // The id is inside the encryption too, which is what ties the text to this message
  if (value.encrypted && !value.clientId) {
    ctx.addIssue({ code: "custom", message: "Invalid client id", path: ["clientId"] });
  }
};

/** Which member list a message to an encrypted group was encrypted for (M16) */
const epoch = z.coerce.number().int().min(1);

const sendMessageFields = z.object({
  content: messageContent.optional(),
  encrypted: encryptedBody.optional(),
  // Clients send text. Images come from the upload route, system messages
  // only from the server, so neither can be faked.
  type: z.literal("text", { error: "Only text messages can be sent here" }).default("text"),
  replyTo: objectIdSchema.optional(),
  clientId: clientIdSchema.optional(),
  epoch: epoch.optional(),
});
export const sendMessageSchema = sendMessageFields
  .superRefine(needsBody)
  .superRefine(needsClientId);
export const socketSendSchema = sendMessageFields
  .extend({ chatId: objectIdSchema })
  .superRefine(needsBody)
  .superRefine(needsClientId);

/** Text fields sent next to a photo. A form sends an empty string for "none" */
export const imageMessageSchema = z.object({
  replyTo: z.preprocess((v) => v || undefined, objectIdSchema.optional()),
});

/** Fields sent next to an encrypted photo */
export const sealedPhotoSchema = imageMessageSchema.extend({
  clientId: clientIdSchema,
  ciphertext,
  commitment: base64Of32,
  epoch: epoch.optional(),
});

const editMessageFields = z.object({
  content: messageContent.optional(),
  encrypted: encryptedBody.optional(),
  epoch: epoch.optional(),
});
export const editMessageSchema = editMessageFields.superRefine(needsBody);
export const socketEditSchema = editMessageFields
  .extend({ messageId: objectIdSchema })
  .superRefine(needsBody);

/** Who a deletion is for. Missing means everyone, as before scopes existed. */
export const deleteScopeSchema = z
  .enum(["me", "everyone"], { error: "Delete for me or for everyone" })
  .default("everyone");

export const deleteQuerySchema = z.object({ scope: deleteScopeSchema });

/** Several messages of one chat at once (multi-select) */
export const bulkDeleteSchema = z.object({
  messageIds: z
    .array(objectIdSchema, { error: "Pick the messages to delete" })
    .min(1, "Pick the messages to delete")
    .max(100, "Delete at most 100 messages at a time"),
  scope: z.enum(["me", "everyone"], { error: "Delete for me or for everyone" }),
});

export const chatTimerSchema = z.object({ seconds: timerSchema });

// ─── Cursor-based pagination schema ───────────────────────────────────────────
// cursor = the _id of the oldest message the client currently has
// limit  = how many messages to fetch (default 30, max 50)
export const messagePaginationSchema = z.object({
  cursor: objectIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

// ─── Chat list paging (optional) ──────────────────────────────────────────────
// limit  = page size (omit for the whole list)
// before = updatedAt of the last chat the client has
export const chatListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  before: z.coerce.date().optional(),
});

// ─── Kept for report/admin endpoints that still use offset ────────────────────
export const offsetPaginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** Exactly one emoji as keyboards send it: sequences like ❤️‍🔥 and flags count as one. */
const SINGLE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

export const reactionSchema = z.object({
  emoji: z
    .string({ error: "Emoji is required" })
    .max(40, "Invalid emoji")
    .regex(SINGLE_EMOJI, "Invalid emoji"),
});

export const createReportSchema = z.object({
  targetType: z.enum(["user", "message"], {
    error: "Target type is required",
  }),
  targetId: objectIdSchema,
  reason: z.enum(["spam", "harassment", "hate_speech", "inappropriate_content", "other"], {
    error: "Reason is required",
  }),
  description: z.string().trim().max(500, "Description cannot exceed 500 characters").optional(),
  /**
   * Encrypted messages: what each said and the key that proves it, for the reported one
   * and those before it (services/franking.service.ts)
   */
  reveal: z
    .array(
      z.object({
        messageId: objectIdSchema,
        payload: z.string().max(40_000),
        key: base64Of32,
      }),
    )
    .max(6)
    .optional(),
});

export const updateReportStatusSchema = z.object({
  status: z.enum(["reviewed", "resolved", "dismissed"], {
    error: "Status is required",
  }),
  /** Kept in the moderation log */
  note: z.string().trim().max(500, "Keep the note under 500 characters").optional(),
});

export type CreateDirectChatSchema = z.infer<typeof createDirectChatSchema>;
export type CreateGroupChatSchema = z.infer<typeof createGroupChatSchema>;
export type SendMessageSchema = z.infer<typeof sendMessageSchema>;
export type MessagePaginationSchema = z.infer<typeof messagePaginationSchema>;
export type OffsetPaginationSchema = z.infer<typeof offsetPaginationSchema>;
export type ReactionSchema = z.infer<typeof reactionSchema>;
export type CreateReportSchema = z.infer<typeof createReportSchema>;
export type UpdateReportStatusSchema = z.infer<typeof updateReportStatusSchema>;
