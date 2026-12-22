import { Request, Response } from "express";
import { toggleReactionService } from "../services/reaction.service.ts";
import { reactionSchema } from "../validations/chat.validation.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";

// ─── POST /api/messages/:messageId/reactions — Toggle a reaction ──────────────
export const toggleReaction = asyncHandler(async (req: Request, res: Response) => {
  const parsed = reactionSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  // The service tells the chat's members
  const reactions = await toggleReactionService({
    messageId: req.params.messageId as string,
    userId: req.user!._id.toString(),
    emoji: parsed.data.emoji,
  });

  res.status(200).json(createApiResponse(200, "Reaction updated", { reactions }));
});
