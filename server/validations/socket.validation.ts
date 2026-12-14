import { z } from "zod";
import { editMessageSchema, reactionSchema, sendMessageSchema } from "./chat.validation.ts";

/*
 * One schema per client → server socket event. Payloads that don't match are
 * rejected before any handler logic or DB work runs (S3). Unknown keys are
 * stripped, so handlers only ever see fields declared here.
 */

export const objectIdSchema = z.string().regex(/^[a-f0-9]{24}$/i, "Invalid id");

export const socketSchemas = {
  // `type` is accepted only as "text" (see sendMessageSchema): images come
  // from the upload route and system messages from the server (S2)
  "message:send": sendMessageSchema.extend({
    chatId: objectIdSchema,
    replyTo: objectIdSchema.optional(),
  }),
  "message:edit": editMessageSchema.extend({ messageId: objectIdSchema }),
  "message:delete": z.object({ messageId: objectIdSchema, chatId: objectIdSchema.optional() }),
  "message:read": z.object({ chatId: objectIdSchema }),
  "message:react": reactionSchema.extend({
    messageId: objectIdSchema,
    chatId: objectIdSchema.optional(),
  }),
  "typing:start": z.object({ chatId: objectIdSchema }),
  "typing:stop": z.object({ chatId: objectIdSchema }),
  // Ack-only events: nothing to send
  "match:find": z.undefined(),
  "match:cancel": z.undefined(),
  // A JWT is three base64url parts; anything much longer is not ours
  "auth:refresh": z.string().min(1).max(4096),
} as const;

export type SocketEvent = keyof typeof socketSchemas;
export type SocketPayload<E extends SocketEvent> = z.infer<(typeof socketSchemas)[E]>;

/** Parses a payload; returns the data or the first issue's message. */
export const parseSocketPayload = <E extends SocketEvent>(
  event: E,
  payload: unknown,
): { ok: true; data: SocketPayload<E> } | { ok: false; error: string } => {
  const result = socketSchemas[event].safeParse(payload);
  if (result.success) return { ok: true, data: result.data as SocketPayload<E> };
  return { ok: false, error: result.error.issues[0]?.message ?? "Invalid payload" };
};
