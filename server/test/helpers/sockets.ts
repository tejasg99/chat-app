import { beforeAll, afterAll, afterEach } from "vitest";
import type { AddressInfo } from "net";
import { io as ioClient, type Socket } from "socket.io-client";
import { buildServer, type AppServer } from "../../createServer.ts";
import type { TestUser } from "./auth.ts";

/**
 * Starts a real HTTP + Socket.io server for the test file (in-memory adapter)
 * and returns helpers to connect users and wait for events.
 */
export const useSocketServer = () => {
  let server: AppServer;
  let url: string;
  const open: Socket[] = [];

  beforeAll(async () => {
    server = await buildServer({ redisAdapter: false });
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    url = `http://localhost:${(server.httpServer.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    open.splice(0).forEach((s) => s.close());
  });

  afterAll(async () => {
    await server.close();
  });

  /** Connects and resolves once the server has finished setting the socket up. */
  const connect = (user: Pick<TestUser, "accessToken">): Promise<Socket> =>
    new Promise((resolve, reject) => {
      const socket = ioClient(url, {
        auth: { token: user.accessToken },
        transports: ["websocket"],
        reconnection: false,
      });
      open.push(socket);
      socket.once("presence:snapshot", () => resolve(socket));
      socket.on("connect_error", reject);
    });

  const waitFor = <T>(socket: Socket, event: string, ms = 3000): Promise<T> =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
      socket.once(event, (arg: T) => {
        clearTimeout(t);
        resolve(arg);
      });
    });

  /** Every `event` the socket receives from now on. */
  const record = <T>(socket: Socket, event: string): T[] => {
    const seen: T[] = [];
    socket.on(event, (arg: T) => seen.push(arg));
    return seen;
  };

  return { connect, waitFor, record };
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
