import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";
import { toggleReaction } from "../repositories/reaction.repository.ts";
import { findMessageById } from "../repositories/message.repository.ts";
import { requireCanPost } from "./message.service.ts";
import type { IMessage, IReaction, IReactionToggleInput } from "../types/index.ts";

export const toggleReactionService = async (
  input: IReactionToggleInput,
): Promise<{ message: IMessage; reactions: IReaction[] }> => {
  const { messageId, userId, emoji } = input;

  if (!isObjectId(messageId)) throw new ApiError(404, "Message not found");
  const message = await findMessageById(messageId);
  if (!message) throw new ApiError(404, "Message not found");

  // Same rule as sending: a member, and not blocked either way in a direct chat (S20)
  await requireCanPost(message.chat.toString(), userId);
  if (message.isDeleted) throw new ApiError(400, "Cannot react to a deleted message");

  const updated = await toggleReaction(messageId, userId, emoji);
  if (!updated) throw new ApiError(500, "Failed to update reaction");

  return {
    message: updated,
    reactions: updated.reactions,
  };
};
