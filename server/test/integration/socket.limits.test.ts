import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "net";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import app from "../../app.ts";
import { buildServer, type AppServer } from "../../createServer.ts";
import { redisClient } from "../../config/redis.ts";
import { claimsKey, MAX_SOCKETS_PER_USER } from "../../services/connectionLimit.service.ts";
import { MAX_SOCKET_MESSAGE_BYTES, TOO_MANY_SOCKETS } from "../../sockets/index.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { allowGroupAdds, authHeader, createGroupChat } from "../helpers/chat.ts";

// Milestone 12: how much one client can ask of the socket server (S28).

/** Runs once, right after the handshake has read the user's chats and before it's done */
const { duringHandshake } = vi.hoisted(() => ({
  duringHandshake: { run: null as null | (() => Promise<unknown>) },
}));
vi.mock("../../repositories/chat.repository.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../repositories/chat.repository.ts")>();
  return {
    ...actual,
    findChatIdsByUserId: async (userId: string) => {
      const chatIds = await actual.findChatIdsByUserId(userId);
      const run = duringHandshake.run;
      duringHandshake.run = null;
      await run?.();
      return chatIds;
    },
  };
});

useTestDb();

const HANDSHAKES = 4;
let server: AppServer;
let limited: AppServer;
const sockets: Socket[] = [];

const listen = async (s: AppServer) => {
  await new Promise<void>((resolve) => s.httpServer.listen(0, resolve));
};
const urlOf = (s: AppServer) => `http://localhost:${(s.httpServer.address() as AddressInfo).port}`;

beforeAll(async () => {
  limited = await buildServer({
    redisAdapter: false,
    handshakeLimit: { capacity: HANDSHAKES, perSecond: 0.001 },
  });
  // Built last: broadcasts go through the newest server
  server = await buildServer({ redisAdapter: false });
  await Promise.all([listen(limited), listen(server)]);
});
afterEach(() => sockets.splice(0).forEach((s) => s.close()));
afterAll(async () => {
  await Promise.all([server.close(), limited.close()]);
});

/** Connects; resolves when the server has finished setting up, rejects when refused. */
const connect = (
  user: TestUser,
  { to = server, options = {} }: { to?: AppServer; options?: object } = {},
): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = ioClient(urlOf(to), {
      auth: { token: user.accessToken },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
      ...options,
    });
    sockets.push(socket);
    socket.once("presence:snapshot", () => resolve(socket));
    socket.once("connect_error", reject);
  });

describe("connections per person", () => {
  it("refuses one more than the limit, until another closes", async () => {
    const [me, other] = await Promise.all([createTestUser(), createTestUser()]);
    // All at once, so a check that isn't atomic would let too many in
    const results = await Promise.allSettled(
      Array.from({ length: MAX_SOCKETS_PER_USER + 3 }, () => connect(me)),
    );
    const open = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    const refused = results.flatMap((r) => (r.status === "rejected" ? [r.reason.message] : []));
    expect(open).toHaveLength(MAX_SOCKETS_PER_USER);
    expect(refused).toEqual(Array(3).fill(TOO_MANY_SOCKETS));

    // Someone else isn't affected
    await connect(other);

    open[0].close();
    await vi.waitFor(async () =>
      expect(await redisClient.zcard(claimsKey(me._id))).toBe(MAX_SOCKETS_PER_USER - 1),
    );
    await connect(me);
  });

  it("counts this server's sockets while Redis can't", async () => {
    const me = await createTestUser();
    const evalSpy = vi.spyOn(redisClient, "eval").mockRejectedValue(new Error("down"));
    try {
      for (let i = 0; i < MAX_SOCKETS_PER_USER; i++) await connect(me);
      await expect(connect(me)).rejects.toThrow(TOO_MANY_SOCKETS);
    } finally {
      evalSpy.mockRestore();
    }
  });
});

describe("handshakes per address", () => {
  it("refuses more than the limit before looking at who's asking", async () => {
    const junk = { accessToken: "junk" } as TestUser;
    for (let i = 0; i < HANDSHAKES; i++) {
      await expect(connect(junk, { to: limited })).rejects.toThrow("Invalid token");
    }
    const me = await createTestUser();
    await expect(connect(me, { to: limited })).rejects.toThrow("websocket error");
  });

  it("an address made up in X-Forwarded-For doesn't get its own budget", async () => {
    // The test connects from loopback, which is trusted, so the hop before it counts:
    // the last entry, added by the proxy, and not what the client claims before it
    const attempt = (i: number) =>
      connect({ accessToken: "junk" } as TestUser, {
        to: limited,
        options: { extraHeaders: { "X-Forwarded-For": `10.9.8.${i}, 203.0.113.7` } },
      });
    for (let i = 0; i < HANDSHAKES; i++) await expect(attempt(i)).rejects.toThrow("Invalid token");
    await expect(attempt(99)).rejects.toThrow("websocket error");
  });
});

describe("transport", () => {
  it("takes no HTTP long-polling", async () => {
    const res = await fetch(`${urlOf(server)}/socket.io/?EIO=4&transport=polling`);
    expect(res.status).toBe(400);
  });

  it("drops a client that sends a huge message, and takes the longest real one", async () => {
    const [me, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const group = await createGroupChat(me, [b, c]);
    const socket = await connect(me);
    // Four bytes each: the most 5000 characters can take
    const longest = await socket
      .timeout(5000)
      .emitWithAck("message:send", { chatId: group._id, content: "😀".repeat(2500) });
    expect(longest.ok).toBe(true);

    const closed = new Promise((resolve) => socket.once("disconnect", resolve));
    socket.emit("message:send", {
      chatId: group._id,
      content: "x".repeat(MAX_SOCKET_MESSAGE_BYTES + 1),
    });
    await expect(closed).resolves.toBe("transport close");
  });
});

describe("changes during the handshake (S28)", () => {
  const setup = async () => {
    const [owner, member, third] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const group = await createGroupChat(owner, [member, third]);
    return { owner, member, third, chatId: group._id };
  };
  const say = (user: TestUser, chatId: string, content: string) =>
    request(app)
      .post(`/api/chats/${chatId}/messages`)
      .set(authHeader(user))
      .send({ content })
      .expect(201);
  const recordMessages = (socket: Socket) => {
    const seen: string[] = [];
    socket.on("message:new", (m: { content: string }) => seen.push(m.content));
    return seen;
  };

  it("someone removed meanwhile doesn't stay in the room", async () => {
    const { owner, member, third, chatId } = await setup();
    const witness = recordMessages(await connect(third));

    duringHandshake.run = () =>
      request(app)
        .delete(`/api/chats/${chatId}/members/${member._id}`)
        .set(authHeader(owner))
        .expect(200);
    const seen = recordMessages(await connect(member));

    await say(owner, chatId, "after the removal");
    await vi.waitFor(() => expect(witness).toContain("after the removal"));
    expect(seen).not.toContain("after the removal");
  });

  it("someone added meanwhile gets the chat's messages", async () => {
    const { owner, chatId } = await setup();
    const late = await createTestUser();
    await allowGroupAdds(late);
    duringHandshake.run = () =>
      request(app)
        .post(`/api/chats/${chatId}/members`)
        .set(authHeader(owner))
        .send({ members: [late._id] })
        .expect(200);
    const seen = recordMessages(await connect(late));

    await say(owner, chatId, "welcome");
    await vi.waitFor(() => expect(seen).toContain("welcome"));
  });

  it("a session signed out meanwhile is dropped", async () => {
    const me = await createTestUser();
    duringHandshake.run = () =>
      request(app).post("/api/auth/logout-all").set(authHeader(me)).expect(200);
    const socket = ioClient(urlOf(server), {
      auth: { token: me.accessToken },
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    const ended = await new Promise((resolve) => {
      socket.once("disconnect", resolve);
      socket.once("connect_error", (err) => resolve(err.message));
      socket.once("presence:snapshot", () => resolve("connected"));
    });
    expect(["io server disconnect", "Session ended"]).toContain(ended);
  });
});
