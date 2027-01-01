import { Request, Response } from "express";
import { z } from "zod";
import { listModerationLog } from "../services/moderationLog.service.ts";
import { revealReporterEmailService } from "../services/report.service.ts";
import { listUserChatsForAdmin, readChatForAdmin } from "../services/adminChat.service.ts";
import { offsetPaginationSchema } from "../validations/chat.validation.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";

// ─── GET /api/admin/log — Moderation history, newest first (S33) ──────────────
export const getModerationLog = asyncHandler(async (req: Request, res: Response) => {
  const parsed = offsetPaginationSchema.safeParse(req.query);
  if (!parsed.success) throw parsed.error;
  const result = await listModerationLog(parsed.data.page, parsed.data.limit);
  res.status(200).json(createApiResponse(200, "Moderation log", result));
});

const revealSchema = z.object({
  reason: z
    .string({ error: "Say why you need this" })
    .trim()
    .min(3, "Say why you need this")
    .max(500, "Keep the reason under 500 characters"),
});

// ─── POST /api/admin/reports/:reportId/reporter — Open a reporter's email ─────
// A POST because it writes to the log: every look at a reporter's address is recorded.
export const revealReporter = asyncHandler(async (req: Request, res: Response) => {
  const parsed = revealSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw parsed.error;
  const result = await revealReporterEmailService(
    String(req.params.reportId),
    req.user!,
    parsed.data.reason,
  );
  res.status(200).json(createApiResponse(200, "Reporter's email", result));
});

const readChatSchema = revealSchema.extend({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

// ─── POST /api/admin/users/:userId/chats — Someone's chats, for moderation ─────
// POST, with a reason, because every look is logged (S33)
export const listUserChats = asyncHandler(async (req: Request, res: Response) => {
  const parsed = revealSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw parsed.error;
  const result = await listUserChatsForAdmin(
    String(req.params.userId),
    req.user!,
    parsed.data.reason,
  );
  res.status(200).json(createApiResponse(200, "Chats", result));
});

// ─── POST /api/admin/chats/:chatId/messages — Read a chat, reported or not ─────
export const readChat = asyncHandler(async (req: Request, res: Response) => {
  const parsed = readChatSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw parsed.error;
  const { reason, cursor, limit } = parsed.data;
  const result = await readChatForAdmin(String(req.params.chatId), req.user!, reason, {
    cursor,
    limit,
  });
  res.status(200).json(createApiResponse(200, "Messages", result));
});
