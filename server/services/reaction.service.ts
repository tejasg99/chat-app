import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";
import { toggleReaction } from "../repositories/reaction.repository.ts";
import { findMessageById } from "../repositories/message.repository.ts";
import { requireCanPost } from "./message.service.ts";
import { emitToEach, whoCanSee } from "./audience.service.ts";
import { toReactionDTOs } from "../utils/serializers.ts";
import type { IReactionToggleInput, ReactionDTO } from "../types/index.ts";

/** Adds or takes back a reaction, and tells everyone who can see the message. */
export const toggleReactionService = async (
  input: IReactionToggleInput,
): Promise<ReactionDTO[]> => {
  const { messageId, userId, emoji } = input;

  if (!isObjectId(messageId)) throw new ApiError(404, "Message not found");
  const message = await findMessageById(messageId);
  if (!message) throw new ApiError(404, "Message not found");

  // Same rule as sending: a member, and not blocked either way in a direct chat (S20)
  const chatId = message.chat.toString();
  const audience = await requireCanPost(chatId, userId);
  const viewers = whoCanSee(audience, message.createdAt);
  if (!viewers.includes(userId)) throw new ApiError(404, "Message not found");
  if (message.isDeleted) throw new ApiError(400, "Cannot react to a deleted message");

  const updated = await toggleReaction(messageId, userId, emoji);
  if (!updated) throw new ApiError(500, "Failed to update reaction");

  const reactions = toReactionDTOs(updated.reactions);
  emitToEach(
    viewers,
    () => ({ messageId, chatId, reactions }),
    (to, payload) => to.emit("message:reaction", payload),
  );
  return reactions;
};
