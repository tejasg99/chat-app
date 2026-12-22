// ─── Message requests (S27) ───────────────────────────────────────────────────
// The first direct message to someone you share no chat with waits in their
// "Requests" until they accept. Until then nothing about them reaches the sender
// (receipts, delivery, typing, online), photos aren't loaded, and the sender has
// MAX_REQUEST_MESSAGES messages.

import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";
import { acceptRequest, declineRequest, findChatById } from "../repositories/chat.repository.ts";
import { markDeliveredUpTo } from "../repositories/chatMemberState.repository.ts";
import { pairBlockState } from "./block.service.ts";
import { chatDTOFor, sendChatUpdate } from "./chatView.service.ts";
import { isOnline, syncPresenceBetween } from "./presence.service.ts";
import { toUsers } from "../sockets/realtime.ts";
import type { ChatDTO } from "../types/index.ts";

const GONE = "This request is no longer there";

/** Makes the request in `chatId` an ordinary chat, on behalf of the person it was for. */
export const acceptRequestService = async (chatId: string, userId: string): Promise<ChatDTO> => {
  if (!isObjectId(chatId)) throw new ApiError(404, GONE);
  const pending = await findChatById(chatId);
  if (!pending?.request || pending.request.to.toString() !== userId) throw new ApiError(404, GONE);

  const from = pending.request.from.toString();
  const { aBlockedB } = await pairBlockState(userId, from);
  if (aBlockedB) throw new ApiError(403, "Unblock this person to accept");

  const chat = await acceptRequest(chatId, userId);
  if (!chat) throw new ApiError(404, GONE);
  // What they sent has reached a device; they can be told so now
  if (await isOnline(userId)) await markDeliveredUpTo([{ chatId, userId }], new Date());

  await sendChatUpdate(chat);
  await syncPresenceBetween(userId, from);
  return chatDTOFor(userId, chat);
};

/** Deletes the request for the person it was for. The sender isn't told. */
export const declineRequestService = async (chatId: string, userId: string): Promise<void> => {
  if (!isObjectId(chatId) || !(await declineRequest(chatId, userId))) throw new ApiError(404, GONE);
  toUsers([userId]).emit("chat:removed", { chatId });
};
