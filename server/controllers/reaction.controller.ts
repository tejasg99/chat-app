import { Request, Response } from "express";
import { toggleReactionService } from "../services/reaction.service.ts";
import { reactionSchema } from "../validations/chat.validation.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { toReactionDTOs } from "../utils/serializers.ts";
import { toChat } from "../sockets/realtime.ts";

// ─── POST /api/messages/:messageId/reactions — Toggle a reaction ──────────────
export const toggleReaction = asyncHandler(async (req: Request, res: Response) => {
  const parsed = reactionSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const { message, reactions } = await toggleReactionService({
    messageId: req.params.messageId as string,
    userId: req.user!._id.toString(),
    emoji: parsed.data.emoji,
  });

  const reactionDTOs = toReactionDTOs(reactions);

  // Broadcast the updated reactions to all members of the chat room
  toChat(message.chat.toString()).emit("message:reaction", {
    messageId: message._id.toString(),
    chatId: message.chat.toString(),
    reactions: reactionDTOs,
  });

  res.status(200).json(createApiResponse(200, "Reaction updated", { reactions: reactionDTOs }));
});
