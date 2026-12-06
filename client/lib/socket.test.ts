import { describe, it, expect, afterEach } from "vitest";
import { getSocket, disconnectSocket } from "@/lib/socket";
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
