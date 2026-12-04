import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "net";
import { io as ioClient, type Socket } from "socket.io-client";
import { buildServer, type AppServer } from "../../createServer.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser } from "../helpers/auth.ts";

useTestDb();

let server: AppServer;
let url: string;

beforeAll(async () => {
  server = await buildServer({ redisAdapter: false });
  await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
  url = `http://localhost:${(server.httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await server.close();
});

const connect = (token?: string): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = ioClient(url, {
      auth: token ? { token } : {},
      transports: ["websocket"],
      reconnection: false,
    });
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", (err) => {
      socket.close();
      reject(err);
    });
  });

describe("socket auth handshake", () => {
  it("accepts a valid access token", async () => {
    const user = await createTestUser();
    const socket = await connect(user.accessToken);
    expect(socket.connected).toBe(true);
    socket.close();
  });

  it("rejects a missing token", async () => {
    await expect(connect()).rejects.toThrow("Authentication token missing");
  });

  it("rejects an invalid token", async () => {
    await expect(connect("not-a-jwt")).rejects.toThrow("Invalid or expired token");
  });
});
