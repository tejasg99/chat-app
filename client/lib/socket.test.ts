import { describe, it, expect, afterEach, vi } from "vitest";
import { getSocket, disconnectSocket, TOO_MANY_SOCKETS_RETRY_MS } from "@/lib/socket";
import { useAuthStore } from "@/stores/authStore";

afterEach(() => disconnectSocket());

describe("socket handshake auth", () => {
  it("sends the current in-memory token on every (re)connect", () => {
    const socket = getSocket();
    const auth = socket.auth as (cb: (data: object) => void) => void;

    useAuthStore.setState({ accessToken: "first" });
    let sent: object = {};
    auth((d) => (sent = d));
    expect(sent).toEqual({ token: "first" });

    // After a refresh the next handshake picks up the new token
    useAuthStore.setState({ accessToken: "second" });
    auth((d) => (sent = d));
    expect(sent).toEqual({ token: "second" });
  });

  it("doesn't use cookies for socket auth", () => {
    expect(getSocket().io.opts.withCredentials).toBeFalsy();
  });
});

describe("too many connections (S28)", () => {
  // What socket.io-client raises when the server refuses a handshake
  const refuse = (message: string) =>
    (getSocket() as unknown as { emitReserved: (e: string, err: Error) => void }).emitReserved(
      "connect_error",
      new Error(message),
    );

  afterEach(() => vi.useRealTimers());

  it("tries again after a while, unless signed out meanwhile", () => {
    vi.useFakeTimers();
    const connect = vi.spyOn(getSocket(), "connect").mockReturnThis();
    refuse("Too many connections");
    vi.advanceTimersByTime(TOO_MANY_SOCKETS_RETRY_MS - 1);
    expect(connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(connect).toHaveBeenCalledTimes(1);

    refuse("Too many connections");
    disconnectSocket();
    vi.advanceTimersByTime(TOO_MANY_SOCKETS_RETRY_MS);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("uses websockets only", () => {
    expect(getSocket().io.opts.transports).toEqual(["websocket"]);
  });
});
