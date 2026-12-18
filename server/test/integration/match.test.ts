import { describe, it, expect } from "vitest";
import request from "supertest";
import type { Socket } from "socket.io-client";
import app from "../../app.ts";
import { User } from "../../models/user.model.ts";
import { redisClient } from "../../config/redis.ts";
import { MATCH_QUEUE_KEY, isWaitingForMatch } from "../../services/match.service.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat, listMessages } from "../helpers/chat.ts";
import { useSocketServer, sleep } from "../helpers/sockets.ts";
import type { ChatDTO, MatchAck } from "../../types/index.ts";

// Random matching: two people who both ask get a new direct chat. Nobody is
// paired without asking, with themselves, across a block or with someone they
// already have a DM with.

useTestDb();
const { connect, waitFor } = useSocketServer();

const find = (socket: Socket): Promise<MatchAck> => socket.timeout(3000).emitWithAck("match:find");
const cancel = (socket: Socket): Promise<{ ok: boolean }> =>
  socket.timeout(3000).emitWithAck("match:cancel");

const twoOnline = async (): Promise<[TestUser, TestUser, Socket, Socket]> => {
  const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
  const [sa, sb] = await Promise.all([connect(a), connect(b)]);
  return [a, b, sa, sb];
};

describe("random matching", () => {
  it("pairs two people who both ask, in a new direct chat", async () => {
    const [a, b, sa, sb] = await twoOnline();

    expect(await find(sa)).toEqual({ ok: true, status: "waiting" });
    expect(await isWaitingForMatch(a._id)).toBe(true);

    const found = waitFor<{ chat: ChatDTO }>(sa, "match:found");
    const ack = await find(sb);
    if (!ack.ok || ack.status !== "matched")
      throw new Error(`expected a match: ${JSON.stringify(ack)}`);

    expect(ack.chat.type).toBe("direct");
    expect(ack.chat.members.map((m) => m._id).sort()).toEqual([a._id, b._id].sort());
    // Public fields only: matching never reveals an email
    expect(ack.chat.members.every((m) => m.email === undefined)).toBe(true);
    expect((await found).chat._id).toBe(ack.chat._id);
    expect(await redisClient.zcard(MATCH_QUEUE_KEY)).toBe(0);

    // The chat opens with a note saying how it started
    const messages = await listMessages(a, ack.chat._id);
    expect(messages).toHaveLength(1);
    expect(messages[0].type).toBe("system");
    expect(messages[0].system?.event).toBe("random_match");
  });

  it("doesn't pair someone with themselves", async () => {
    const a = await createTestUser();
    const [tab1, tab2] = [await connect(a), await connect(a)];
    expect(await find(tab1)).toEqual({ ok: true, status: "waiting" });
    expect(await find(tab2)).toEqual({ ok: true, status: "waiting" });
    expect(await redisClient.zcard(MATCH_QUEUE_KEY)).toBe(1);
  });

  it("stops waiting on cancel", async () => {
    const [a, , sa, sb] = await twoOnline();
    await find(sa);
    expect(await cancel(sa)).toEqual({ ok: true });
    expect(await isWaitingForMatch(a._id)).toBe(false);
    expect(await find(sb)).toEqual({ ok: true, status: "waiting" });
  });

  it("stops waiting when the asking tab disconnects", async () => {
    const [a, , sa] = await twoOnline();
    await find(sa);
    sa.close();
    for (let i = 0; i < 20 && (await isWaitingForMatch(a._id)); i++) await sleep(25);
    expect(await isWaitingForMatch(a._id)).toBe(false);
  });

  it("never pairs across a block, in either direction", async () => {
    const [a, b, sa, sb] = await twoOnline();
    await request(app).post(`/api/users/block/${a._id}`).set(authHeader(b)).expect(200);

    expect(await find(sa)).toEqual({ ok: true, status: "waiting" });
    expect(await find(sb)).toEqual({ ok: true, status: "waiting" });
    expect(await redisClient.zcard(MATCH_QUEUE_KEY)).toBe(2);
  });

  it("skips people you already have a direct chat with", async () => {
    const [a, b, sa, sb] = await twoOnline();
    await createDirectChat(a, b);

    await find(sa);
    expect(await find(sb)).toEqual({ ok: true, status: "waiting" });
  });

  it("passes over a queue entry left by someone who went offline", async () => {
    const [, c, , sc] = await twoOnline();
    const [ghost, b] = await Promise.all([createTestUser(), createTestUser()]);
    // As if ghost's server died before it could take them out of the queue
    await redisClient.zadd(MATCH_QUEUE_KEY, 1, ghost._id);

    expect(await find(sc)).toEqual({ ok: true, status: "waiting" });
    expect(await redisClient.zrange(MATCH_QUEUE_KEY, 0, -1)).toEqual([c._id]);

    const ack = await find(await connect(b));
    expect(ack.ok && ack.status).toBe("matched");
  });

  it("is rate limited", async () => {
    const [, , sa] = await twoOnline();
    const acks = [];
    for (let i = 0; i < 7; i++) acks.push(await find(sa));
    expect(acks.some((a) => !a.ok)).toBe(true);
  });

  it("refuses someone whose email isn't verified, until they verify", async () => {
    const user = await createTestUser({ verified: false });
    const socket = await connect(user);
    expect(await find(socket)).toEqual({ ok: false, error: "Verify your email address first" });
    expect(await isWaitingForMatch(user._id)).toBe(false);

    await User.updateOne({ _id: user._id }, { emailVerified: true });
    expect(await find(socket)).toEqual({ ok: true, status: "waiting" });
  });
});
