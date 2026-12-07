import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "net";
import jwt from "jsonwebtoken";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import app from "../../app.ts";
import { buildServer, type AppServer } from "../../createServer.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, getSetCookie, loginAgain } from "../helpers/auth.ts";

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

const connect = (token: string): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = ioClient(url, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
    });
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", (err) => {
      socket.close();
      reject(err);
    });
  });

/** Signs an access token for a real session with a custom lifetime. */
const tokenFor = (user: { _id: string; email: string; refreshToken: string }, expiresIn: number) =>
  jwt.sign(
    { userId: user._id, email: user.email, sid: user.refreshToken.split(".")[0] },
    "test-access-secret",
    { expiresIn },
  );

const waitFor = <T>(socket: Socket, event: string, ms = 4000): Promise<T> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
    socket.once(event, (arg: T) => {
      clearTimeout(t);
      resolve(arg);
    });
  });

describe("socket auth with sessions", () => {
  it("rejects an expired token with a message the client can act on", async () => {
    const user = await createTestUser();
    await expect(connect(tokenFor(user, -10))).rejects.toThrow("Token expired");
  });

  it("accepts the access token from a refresh after expiry", async () => {
    const user = await createTestUser();
    await expect(connect(tokenFor(user, -10))).rejects.toThrow("Token expired");

    const res = await request(app)
      .post("/api/auth/refresh-token")
      .set("Cookie", user.refreshCookie);
    const socket = await connect(res.body.data.accessToken);
    expect(socket.connected).toBe(true);
    socket.close();
  });

  it("rejects a still-valid token whose session was logged out", async () => {
    const user = await createTestUser();
    await request(app).post("/api/auth/logout").set("Cookie", user.refreshCookie);
    await expect(connect(user.accessToken)).rejects.toThrow("Session ended");
  });

  it("disconnects the socket when its access token expires", async () => {
    const user = await createTestUser();
    // exp is whole seconds, so 1s could already be over by the handshake
    const socket = await connect(tokenFor(user, 2));
    const expired = waitFor(socket, "auth:expired");
    const reason = waitFor<string>(socket, "disconnect");
    await expired;
    expect(await reason).toBe("io server disconnect");
  });

  it("stays connected past the old expiry after auth:refresh", async () => {
    const user = await createTestUser();
    const socket = await connect(tokenFor(user, 1));

    const ack = await socket.emitWithAck("auth:refresh", tokenFor(user, 60));
    expect(ack).toEqual({ ok: true });

    await new Promise((r) => setTimeout(r, 1500));
    expect(socket.connected).toBe(true);
    socket.close();
  });

  it("refuses auth:refresh with another user's token", async () => {
    const alice = await createTestUser();
    const bob = await createTestUser();
    const socket = await connect(alice.accessToken);
    expect(await socket.emitWithAck("auth:refresh", bob.accessToken)).toEqual({ ok: false });
    expect(await socket.emitWithAck("auth:refresh", "junk")).toEqual({ ok: false });
    socket.close();
  });

  it("logout disconnects that session's sockets but not other devices", async () => {
    const user = await createTestUser();
    const second = await loginAgain(user);
    const a = await connect(user.accessToken);
    const b = await connect(second.accessToken);

    const gone = waitFor<string>(a, "disconnect");
    await request(app).post("/api/auth/logout").set("Cookie", user.refreshCookie);
    expect(await gone).toBe("io server disconnect");

    await new Promise((r) => setTimeout(r, 100));
    expect(b.connected).toBe(true);
    b.close();
  });

  it("refresh-token reuse disconnects the session's sockets", async () => {
    const user = await createTestUser();
    const socket = await connect(user.accessToken);

    const rotated = await request(app)
      .post("/api/auth/refresh-token")
      .set("Cookie", user.refreshCookie);
    expect(getSetCookie(rotated, "refreshToken")).toBeDefined();

    // Force the grace window shut, then replay the old token
    const { Session } = await import("../../models/session.model.ts");
    await Session.updateOne(
      { _id: user.refreshToken.split(".")[0] },
      { rotatedAt: new Date(Date.now() - 60_000) },
    );
    const gone = waitFor<string>(socket, "disconnect");
    const replay = await request(app)
      .post("/api/auth/refresh-token")
      .set("Cookie", user.refreshCookie);
    expect(replay.status).toBe(401);
    expect(await gone).toBe("io server disconnect");
  });
});
