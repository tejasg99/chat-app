// ─── Realtime fan-out ─────────────────────────────────────────────────────────
// Services call these after changing data, whether the change came over REST
// or a socket. Every socket joins:
//   user:<id>  all of that user's tabs and devices
//   chat:<id>  one room per chat the user belongs to, joined on connect
// Room membership changes go through the adapter (socketsJoin/socketsLeave),
// so they reach sockets on every node when the Redis adapter is on.
//
// Before initSocket() runs (scripts, unit tests) every call is a no-op.

import type { Server } from "socket.io";
import type {
  ClientToServerEvents,
  InterServerEvents,
  ServerToClientEvents,
  SocketData,
} from "../types/index.ts";

type IoServer = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
type Broadcast = ReturnType<IoServer["to"]>;

let io: IoServer | null = null;

export const setRealtimeServer = (server: IoServer | null): void => {
  io = server;
};

export const userRoom = (userId: string): string => `user:${userId}`;
export const chatRoom = (chatId: string): string => `chat:${chatId}`;

const noop = { emit: () => true } as unknown as Broadcast;

/** Everyone in the chat (all members' connected sockets). */
export const toChat = (chatId: string): Broadcast => (io ? io.to(chatRoom(chatId)) : noop);

/** Every socket of the given users. */
export const toUsers = (userIds: string[]): Broadcast =>
  io && userIds.length > 0 ? io.to(userIds.map(userRoom)) : noop;

/** Subscribes the users' connected sockets to the chat's room. */
export const joinChatRoom = (userIds: string[], chatId: string): void => {
  if (io && userIds.length > 0) io.in(userIds.map(userRoom)).socketsJoin(chatRoom(chatId));
};

/** Unsubscribes the users' connected sockets from the chat's room. */
export const leaveChatRoom = (userIds: string[], chatId: string): void => {
  if (io && userIds.length > 0) io.in(userIds.map(userRoom)).socketsLeave(chatRoom(chatId));
};

/** Drops every socket of a user, on every node (ban, account deletion). */
export const disconnectUser = (userId: string): void => {
  if (io) io.in(userRoom(userId)).disconnectSockets(true);
};
