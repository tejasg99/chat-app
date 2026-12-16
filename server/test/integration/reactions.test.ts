import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat } from "../helpers/chat.ts";

useTestDb();
const { connect, waitFor } = useSocketServer();

interface Reaction {
  emoji: string;
  reactedBy: string[];
}

const send = async (user: TestUser, chatId: string, content = "Pears or apples?") => {
  const res = await request(app)
    .post(`/api/chats/${chatId}/messages`)
    .set(authHeader(user))
    .send({ content });
  expect(res.status).toBe(201);
  return res.body.data._id as string;
};

const react = (user: TestUser, messageId: string, emoji: string) =>
  request(app).post(`/api/messages/${messageId}/reactions`).set(authHeader(user)).send({ emoji });

const reactionsOf = (res: request.Response): Reaction[] => res.body.data.reactions;

async function setup() {
  const [ana, ben] = await Promise.all([createTestUser(), createTestUser()]);
  const chat = await createDirectChat(ana, ben);
  const messageId = await send(ana, chat._id);
  return { ana, ben, chat, messageId };
}

describe("POST /messages/:id/reactions (toggle)", () => {
  it("adds a reaction, then removes it on the second toggle", async () => {
    const { ben, messageId } = await setup();

    const on = await react(ben, messageId, "👍");
    expect(on.status).toBe(200);
    expect(reactionsOf(on)).toEqual([{ emoji: "👍", reactedBy: [ben._id] }]);

    const off = await react(ben, messageId, "👍");
    expect(off.status).toBe(200);
    expect(reactionsOf(off)).toEqual([]);
  });

  it("collects several people under one emoji, and keeps it while anyone is left", async () => {
    const { ana, ben, messageId } = await setup();

    await react(ana, messageId, "❤️");
    const both = await react(ben, messageId, "❤️");
    expect(reactionsOf(both)).toEqual([{ emoji: "❤️", reactedBy: [ana._id, ben._id] }]);

    const anaLeft = await react(ana, messageId, "❤️");
    expect(reactionsOf(anaLeft)).toEqual([{ emoji: "❤️", reactedBy: [ben._id] }]);
  });

  it("keeps different emoji separate, in the order they were first used", async () => {
    const { ana, ben, messageId } = await setup();

    await react(ana, messageId, "😂");
    await react(ben, messageId, "🎉");
    const res = await react(ben, messageId, "😂");
    expect(reactionsOf(res)).toEqual([
      { emoji: "😂", reactedBy: [ana._id, ben._id] },
      { emoji: "🎉", reactedBy: [ben._id] },
    ]);
  });

  it("shows reactions on the message when history is fetched", async () => {
    const { ben, chat, messageId } = await setup();
    await react(ben, messageId, "👍");

    const res = await request(app).get(`/api/chats/${chat._id}/messages`).set(authHeader(ben));
    const message = res.body.data.messages.find((m: { _id: string }) => m._id === messageId);
    expect(message.reactions).toEqual([{ emoji: "👍", reactedBy: [ben._id] }]);
  });

  it("refuses someone outside the chat", async () => {
    const { messageId } = await setup();
    const stranger = await createTestUser();
    const res = await react(stranger, messageId, "👍");
    expect(res.status).toBe(403);
  });

  it("refuses a deleted message", async () => {
    const { ana, ben, messageId } = await setup();
    const del = await request(app).delete(`/api/messages/${messageId}`).set(authHeader(ana));
    expect(del.status).toBe(200);

    const res = await react(ben, messageId, "👍");
    expect(res.status).toBe(400);
  });

  it("returns 404 for a message that doesn't exist", async () => {
    const { ben } = await setup();
    const res = await react(ben, "0123456789abcdef01234567", "👍");
    expect(res.status).toBe(404);
  });

  it("rejects a missing or oversized emoji", async () => {
    const { ben, messageId } = await setup();
    expect((await react(ben, messageId, "")).status).toBe(422);
    expect((await react(ben, messageId, "x".repeat(50))).status).toBe(422);
  });

  it.each([
    "\u{1F44D}",
    "\u2764\uFE0F",
    "\u2764\uFE0F\u200D\u{1F525}", // heart on fire
    "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}", // family of four
    "\u{1F44D}\u{1F3FD}", // skin tone
    "\u{1F1EE}\u{1F1F3}", // flag
    "1\uFE0F\u20E3", // keycap
  ])("accepts %s", async (emoji) => {
    const { ben, messageId } = await setup();
    expect((await react(ben, messageId, emoji)).status).toBe(200);
  });

  it.each(["call me", "\u{1F44D}\u{1F44D}", "\u{1F44D}!", "7", "#", " \u{1F44D}", "\u200D", "<b>"])(
    "refuses %j: a reaction is one emoji, not a message (S20)",
    async (emoji) => {
      const { ben, messageId } = await setup();
      expect((await react(ben, messageId, emoji)).status).toBe(422);
    },
  );

  it("refuses both sides once either has blocked the other (S20)", async () => {
    const { ana, ben, chat, messageId } = await setup();
    await request(app).post(`/api/users/block/${ben._id}`).set(authHeader(ana)).expect(200);

    expect((await react(ben, messageId, "\u{1F44D}")).status).toBe(403);
    expect((await react(ana, messageId, "\u{1F44D}")).status).toBe(403);

    const sb = await connect(ben);
    const error = waitFor<{ message: string }>(sb, "error");
    sb.emit("message:react", { messageId, emoji: "\u{1F44D}" });
    await expect(error).resolves.toMatchObject({ message: expect.any(String) });

    const history = await request(app).get(`/api/chats/${chat._id}/messages`).set(authHeader(ana));
    expect(history.body.data.messages[0].reactions).toEqual([]);
  });

  it("requires sign-in", async () => {
    const { messageId } = await setup();
    const res = await request(app)
      .post(`/api/messages/${messageId}/reactions`)
      .send({ emoji: "👍" });
    expect(res.status).toBe(401);
  });
});

describe("message:react over the socket", () => {
  it("broadcasts the new reactions to the other member", async () => {
    const { ana, ben, chat, messageId } = await setup();
    const [sa, sb] = await Promise.all([connect(ana), connect(ben)]);

    const arrived = waitFor<{ messageId: string; chatId: string; reactions: Reaction[] }>(
      sa,
      "message:reaction",
    );
    sb.emit("message:react", { messageId, chatId: chat._id, emoji: "🙌" });

    await expect(arrived).resolves.toEqual({
      messageId,
      chatId: chat._id,
      reactions: [{ emoji: "🙌", reactedBy: [ben._id] }],
    });
  });

  it("tells the sender when the reaction is refused", async () => {
    const { ana, ben, chat, messageId } = await setup();
    await request(app).delete(`/api/messages/${messageId}`).set(authHeader(ana));
    const sb = await connect(ben);

    const error = waitFor<{ message: string }>(sb, "error");
    sb.emit("message:react", { messageId, chatId: chat._id, emoji: "🙌" });
    await expect(error).resolves.toMatchObject({ message: expect.any(String) });
  });
});
