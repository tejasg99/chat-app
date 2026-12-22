import api from "@/lib/axios";
import { queryClient } from "@/lib/queryClient";
import { applyTimer, chatCache, chatKeys, markDeleted } from "@/lib/chatCache";
import { refetchLatest } from "@/lib/liveQuery";
import type { ApiResponse, DeleteScope, IChat, IMessage } from "@/types";

/*
 * Deleting and disappearing messages (M14). Each action updates the cache from its
 * own result straight away; the matching socket events (message:hidden,
 * message:deleted, chat:cleared, chat:removed) bring the user's other devices along
 * and are harmless when they arrive here too.
 */

/** Whether "Delete for everyone" applies to all of these, for this person in this chat. */
export function canDeleteForEveryone(
  messages: IMessage[],
  chat: IChat,
  currentUserId: string,
): boolean {
  const isAdmin = chat.type === "group" && chat.admins.includes(currentUserId);
  return (
    messages.length > 0 &&
    messages.every(
      (m) =>
        m.type !== "system" &&
        !m.isDeleted &&
        (m.sender._id === currentUserId || isAdmin),
    )
  );
}

/** Deletes messages of one chat for you or for everyone. Throws what the API says. */
export async function deleteMessages(
  chatId: string,
  messages: IMessage[],
  scope: DeleteScope,
): Promise<void> {
  const ids = messages.map((m) => m._id);
  if (ids.length === 1) {
    await api.delete(`/messages/${ids[0]}`, { params: { scope } });
  } else {
    await api.post("/messages/delete", { messageIds: ids, scope });
  }
  const cache = chatCache(queryClient);
  if (scope === "me") {
    if (cache.removeMessages(chatId, ids))
      refetchLatest(queryClient, chatKeys.list);
  } else {
    for (const id of ids)
      cache.setMessages(chatId, (data) => markDeleted(data, id));
    cache.setList((list) =>
      list?.map((c) =>
        c._id === chatId && c.lastMessage && ids.includes(c.lastMessage._id)
          ? {
              ...c,
              lastMessage: { ...c.lastMessage, isDeleted: true, content: "" },
            }
          : c,
      ),
    );
  }
}

/** Hides everything sent so far from you. */
export async function clearChat(chatId: string): Promise<void> {
  const { data } = await api.post<ApiResponse<{ at: string }>>(
    `/chats/${chatId}/clear`,
  );
  if (data.data) chatCache(queryClient).clearChat(chatId, data.data.at);
}

/** Clears the chat and takes it out of your list until the next message. */
export async function deleteChat(chatId: string): Promise<void> {
  await api.delete(`/chats/${chatId}`);
  chatCache(queryClient).removeChat(chatId);
}

/** Sets the disappearing-message timer; 0 turns it off. */
export async function setChatTimer(
  chatId: string,
  seconds: number,
): Promise<void> {
  await api.put(`/chats/${chatId}/timer`, { seconds });
  chatCache(queryClient).setList((list) => applyTimer(list, chatId, seconds));
}
