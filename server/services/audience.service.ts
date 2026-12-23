import { findChatGates, type ChatGate } from "../repositories/chat.repository.ts";
import { findStatesForChats } from "../repositories/chatMemberState.repository.ts";
import { findUserGates, type UserGate } from "../repositories/user.repository.ts";
import { toUsers } from "../sockets/realtime.ts";
import { isBeforeHistory, viewStart, type MessageView } from "../utils/serializers.ts";
import type { PrivacySubject } from "../utils/privacy.ts";

/*
 * Who is in a chat, and what each of them may see of it.
 *
 * Members don't all get the same event: a photo link is made for one person, a
 * blocked person gets no avatar or receipts, someone who joined later doesn't get
 * changes to older messages, and a request shows less until it's accepted. So
 * events go to each member's own room with their own payload, not to the chat's.
 */

export interface ChatAudience {
  chatId: string;
  type: ChatGate["type"];
  members: string[];
  admins: string[];
  /** Disappearing-message timer in seconds; 0 is off */
  disappearAfter: number;
  /** Only encrypted messages may be sent here (M15) */
  encrypted: boolean;
  /** Encrypted groups: number of the current signed member list; 0 while there's none (M16) */
  epoch: number;
  /** Set while a direct chat waits to be accepted */
  request: { from: string; to: string; count: number; declined: boolean } | null;
  people: Map<string, UserGate>;
  historyFrom: Map<string, Date>;
  /** Members who cleared the chat, and when */
  clearedAt: Map<string, Date>;
}

/** Audiences of the active chats among `chatIds`. */
export const loadAudiences = async (chatIds: string[]): Promise<ChatAudience[]> => {
  if (chatIds.length === 0) return [];
  const [chats, states] = await Promise.all([findChatGates(chatIds), findStatesForChats(chatIds)]);
  const ids = new Set(chats.flatMap((c) => c.members.map(String)));
  const gates = await findUserGates([...ids]);
  const people = new Map(gates.map((u) => [u._id.toString(), u]));

  return chats.map((chat) => {
    const chatId = chat._id.toString();
    return {
      chatId,
      type: chat.type,
      members: chat.members.map(String),
      admins: (chat.admins ?? []).map(String),
      disappearAfter: chat.disappearAfter ?? 0,
      encrypted: !!chat.encryptedAt,
      epoch: chat.epoch ?? 0,
      request: chat.request
        ? {
            from: chat.request.from.toString(),
            to: chat.request.to.toString(),
            count: chat.request.count,
            declined: !!chat.request.declinedAt,
          }
        : null,
      people,
      historyFrom: new Map(
        states
          .filter((s) => s.chat.toString() === chatId && s.historyFrom)
          .map((s) => [s.user.toString(), s.historyFrom as Date]),
      ),
      clearedAt: new Map(
        states
          .filter((s) => s.chat.toString() === chatId && s.clearedAt)
          .map((s) => [s.user.toString(), s.clearedAt as Date]),
      ),
    };
  });
};

export const loadAudience = async (chatId: string): Promise<ChatAudience | null> =>
  (await loadAudiences([chatId]))[0] ?? null;

export const personIn = (audience: ChatAudience, userId: string): PrivacySubject =>
  audience.people.get(userId) ?? { _id: userId };

/** How a member sees this chat's messages. */
export const viewOf = (audience: ChatAudience, userId: string): MessageView => ({
  viewerId: userId,
  historyFrom: audience.historyFrom.get(userId),
  clearedAt: audience.clearedAt.get(userId),
  withholdPhotos: audience.request?.to === userId,
});

/** The oldest a member may see in this chat: when they joined or last cleared it. */
export const historyStartOf = (audience: ChatAudience, userId: string): Date | undefined =>
  viewStart(viewOf(audience, userId)) ?? undefined;

/** Members who still get events: not someone who deleted the request. */
export const reachable = (audience: ChatAudience): string[] =>
  audience.members.filter((id) => !(audience.request?.declined && audience.request.to === id));

/** Reachable members whose history includes a message sent at `createdAt`. */
export const whoCanSee = (audience: ChatAudience, createdAt: Date): string[] =>
  reachable(audience).filter((id) => !isBeforeHistory(createdAt, historyStartOf(audience, id)));

type Emitter = ReturnType<typeof toUsers>;

/** Sends each person their own payload, in one emit per distinct payload. */
export const emitToEach = <T>(
  userIds: string[],
  payloadFor: (userId: string) => T,
  send: (to: Emitter, payload: T) => void,
): void => {
  const groups = new Map<string, { ids: string[]; payload: T }>();
  for (const id of userIds) {
    const payload = payloadFor(id);
    const key = JSON.stringify(payload);
    const group = groups.get(key);
    if (group) group.ids.push(id);
    else groups.set(key, { ids: [id], payload });
  }
  for (const { ids, payload } of groups.values()) send(toUsers(ids), payload);
};
