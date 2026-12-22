import { findStatesForChats } from "../repositories/chatMemberState.repository.ts";
import { countUnreadByChat, findLatestVisible } from "../repositories/message.repository.ts";
import { toUsers } from "../sockets/realtime.ts";
import { isVisibleTo, toChatDTO, viewStart, type MessageView } from "../utils/serializers.ts";
import type { ChatDTO, IChat } from "../types/index.ts";

// Chats as one person sees them. There is no DTO that suits everyone in a chat:
// presence, receipts, avatars and photo links depend on who is looking.

export const memberIdsOf = (chat: IChat): string[] =>
  chat.members.map((m) => String((m as unknown as { _id?: unknown })._id ?? m));

/** Populated chats as `userId` sees them, with their own unread counts. */
export const chatDTOsFor = async (userId: string, chats: IChat[]): Promise<ChatDTO[]> => {
  const states = await findStatesForChats(chats.map((c) => c._id.toString()));
  const byChat = new Map<string, typeof states>();
  for (const state of states) {
    const key = state.chat.toString();
    byChat.set(key, [...(byChat.get(key) ?? []), state]);
  }
  const counts = await countUnreadByChat(
    userId,
    chats.map((c) => {
      const chatId = c._id.toString();
      const own = byChat.get(chatId)?.find((s) => s.user.toString() === userId);
      return { chatId, lastReadAt: own?.lastReadAt ?? null };
    }),
  );
  // chat.lastMessage is everyone's. Where this person may not see it (deleted for
  // themselves, cleared, expired), their preview is the newest message they may see.
  const previews = new Map<string, unknown>();
  await Promise.all(
    chats.map(async (chat) => {
      const chatId = chat._id.toString();
      const own = byChat.get(chatId)?.find((s) => s.user.toString() === userId);
      const view: MessageView = {
        viewerId: userId,
        historyFrom: own?.historyFrom,
        clearedAt: own?.clearedAt,
      };
      if (!chat.lastMessage || isVisibleTo(chat.lastMessage, view)) return;
      previews.set(
        chatId,
        await findLatestVisible(chatId, { viewerId: userId, since: viewStart(view) }),
      );
    }),
  );

  return chats.map((chat) => {
    const chatId = chat._id.toString();
    return toChatDTO(chat, {
      viewerId: userId,
      readStates: byChat.get(chatId),
      unreadCount: counts.get(chatId) ?? 0,
      ...(previews.has(chatId) && { lastMessage: previews.get(chatId) }),
    });
  });
};

export const chatDTOFor = async (userId: string, chat: IChat): Promise<ChatDTO> =>
  (await chatDTOsFor(userId, [chat]))[0];

/**
 * Sends each member the chat as they see it. No unread count: only `chat:new`
 * starts one, and clients keep their own after that.
 */
export const sendChatUpdate = async (
  chat: IChat,
  members: string[] = memberIdsOf(chat),
): Promise<void> => {
  const readStates = await findStatesForChats([chat._id.toString()]);
  // Someone who deleted this request mustn't see it come back
  const declinedBy = chat.request?.declinedAt ? chat.request.to.toString() : null;
  // Nor hear of a chat that was only opened, not written in
  const untold = chat.request && chat.request.count === 0 ? chat.request.to.toString() : null;
  for (const id of members) {
    if (id === declinedBy || id === untold) continue;
    toUsers([id]).emit("chat:updated", toChatDTO(chat, { viewerId: id, readStates }));
  }
};
