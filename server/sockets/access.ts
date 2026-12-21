import type { Socket } from "socket.io";
import { findChatIdsByUserId } from "../repositories/chat.repository.ts";
import { isSessionActive } from "../services/session.service.ts";
import { chatRoom } from "./realtime.ts";
import type {
  ClientToServerEvents,
  InterServerEvents,
  ServerToClientEvents,
  SocketData,
} from "../types/index.ts";

type SocketType = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

/** Someone would have to be added to a chat during every round for more to be needed */
const MAX_ROUNDS = 3;

/**
 * Checks again, now that the socket is in its rooms, what the handshake read
 * before it was (S28). Removing a member updates the database and then takes
 * their sockets out of the room, which can't reach a socket that is still
 * connecting: without this it would join afterwards and stay. From here on
 * either this read sees the removal, or the removal finds the socket in the room.
 * The same goes for being added, and for a session ended meanwhile.
 *
 * Returns false when the session is over and the socket has to go.
 */
export const recheckAccess = async (socket: SocketType): Promise<boolean> => {
  const { userId, sessionId } = socket.data;
  if (!(await isSessionActive(sessionId, userId))) return false;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const before = new Set(socket.data.chatIds);
    const now = await findChatIdsByUserId(userId);
    const current = new Set(now);
    for (const id of before) if (!current.has(id)) await socket.leave(chatRoom(id));
    const added = now.filter((id) => !before.has(id));
    socket.data.chatIds = now;
    if (added.length === 0) break;
    // Joined late, so these need the same second look
    await socket.join(added.map(chatRoom));
  }
  return true;
};
