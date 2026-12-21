import { io, Socket } from "socket.io-client";
import { ClientToServerEvents, ServerToClientEvents } from "@/types";
import { SOCKET_URL } from "@/lib/config";
import { useAuthStore } from "@/stores/authStore";
import { refreshSession } from "@/lib/auth";

type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let socket: AppSocket | null = null;
let unsubscribeToken: (() => void) | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

// Handshake errors a fresh access token can fix
const RECOVERABLE_AUTH_ERRORS = ["Token expired", "Invalid token", "Authentication token missing"];

// The account has too many tabs and devices connected, or reconnected too often.
// socket.io doesn't retry a handshake the server answered, so this tab tries again itself.
const TOO_MANY_SOCKETS = "Too many connections";
export const TOO_MANY_SOCKETS_RETRY_MS = 30_000;

/**
 * Returns the singleton socket instance, creating it if it doesn't exist yet.
 * The socket is created with autoConnect: false so we can manually connect
 * after the user authenticates (in the (main) layout).
 *
 * Auth: the handshake reads the current in-memory access token every time it
 * (re)connects. When the token rotates, the live socket is handed the new one
 * (`auth:refresh`) so the server doesn't drop it at the old token's expiry.
 */
export function getSocket(): AppSocket {
  if (socket) return socket;

  const s: AppSocket = io(SOCKET_URL, {
    autoConnect: false,
    // The server takes nothing else: long-polling would need sticky sessions
    transports: ["websocket"],
    auth: (cb) => cb({ token: useAuthStore.getState().accessToken ?? "" }),
  });
  socket = s;

  // One refresh-and-retry per failed handshake, so a dead session can't loop
  let retriedAuth = false;
  s.on("connect", () => {
    retriedAuth = false;
  });

  s.on("connect_error", (err) => {
    if (err.message === TOO_MANY_SOCKETS) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (socket === s) s.connect();
      }, TOO_MANY_SOCKETS_RETRY_MS);
      return;
    }
    if (retriedAuth || !RECOVERABLE_AUTH_ERRORS.includes(err.message)) {
      // "Session ended": confirm with a refresh, which signs out if it's really over
      if (err.message === "Session ended") refreshSession().catch(() => {});
      return;
    }
    retriedAuth = true;
    refreshSession()
      .then(() => {
        if (socket === s) s.connect();
      })
      .catch(() => {
        // refreshSession already ended the session if it was rejected
      });
  });

  // The server drops sockets whose token expired or whose session was revoked.
  // Refresh: either we get a token and reconnect, or the session really is over.
  s.on("disconnect", (reason) => {
    if (reason !== "io server disconnect" || !useAuthStore.getState().accessToken) return;
    refreshSession()
      .then(() => {
        if (socket === s) s.connect();
      })
      .catch(() => {});
  });

  unsubscribeToken = useAuthStore.subscribe((state, prev) => {
    if (!state.accessToken || state.accessToken === prev.accessToken || !s.connected) return;
    s.emit("auth:refresh", state.accessToken, (res) => {
      // Server refused it: reconnect so the handshake checks the new token
      if (!res?.ok && socket === s) {
        s.disconnect();
        s.connect();
      }
    });
  });

  return s;
}

/**
 * Connects the socket if not already connected.
 */
export function connectSocket(): void {
  const s = getSocket();
  if (!s.connected) {
    s.connect();
  }
}

/**
 * Disconnects the socket and destroys the singleton so a new one can be
 * created on the next getSocket() call.
 */
export function disconnectSocket(): void {
  unsubscribeToken?.();
  unsubscribeToken = null;
  clearTimeout(retryTimer);
  if (socket) {
    const s = socket;
    socket = null;
    s.disconnect();
  }
}
