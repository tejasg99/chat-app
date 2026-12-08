import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat } from "../helpers/chat.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import type { MessageAck, MessageDTO } from "../../types/index.ts";

// Milestone 4: editing your own text messages.

useTestDb();
const { connect, waitFor } = useSocketServer();

const setup = async () => {
  const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
  const chat = await createDirectChat(a, b);
  const sent = await request(app)
    .post(`/api/chats/${chat._id}/messages`)
    .set(authHeader(a))
    .send({ content: "orignal" })
    .expect(201);
  return { a, b, chat, message: sent.body.data as MessageDTO };
};

describe("editing messages", () => {
  it("the sender edits; everyone gets message:updated with editedAt", async () => {
    const { a, b, message } = await setup();
    const sb = await connect(b);

    const updated = waitFor<MessageDTO>(sb, "message:updated");
    const res = await request(app)
      .patch(`/api/messages/${message._id}`)
      .set(authHeader(a))
      .send({ content: "original" })
      .expect(200);

    expect(res.body.data).toMatchObject({ _id: message._id, content: "original" });
    expect(res.body.data.editedAt).toEqual(expect.any(String));
    expect(await updated).toMatchObject({ _id: message._id, content: "original" });
  });

  it("works over the socket with an ack", async () => {
    const { a, message } = await setup();
    const sa = await connect(a);
    const ack = await new Promise<MessageAck>((resolve) =>
      sa.emit("message:edit", { messageId: message._id, content: "fixed" }, resolve),
    );
    expect(ack).toMatchObject({ ok: true, message: { content: "fixed" } });
  });

  it("an unchanged edit isn't marked edited", async () => {
    const { a, message } = await setup();
    const res = await request(app)
      .patch(`/api/messages/${message._id}`)
      .set(authHeader(a))
      .send({ content: "orignal" })
      .expect(200);
    expect(res.body.data.editedAt).toBeNull();
  });

  it("refuses other people's, deleted and empty edits", async () => {
    const { a, b, message } = await setup();
    await request(app)
      .patch(`/api/messages/${message._id}`)
      .set(authHeader(b))
      .send({ content: "hijack" })
      .expect(403);
    await request(app)
      .patch(`/api/messages/${message._id}`)
      .set(authHeader(a))
      .send({ content: "   " })
      .expect(422);

    await request(app).delete(`/api/messages/${message._id}`).set(authHeader(a)).expect(200);
    await request(app)
      .patch(`/api/messages/${message._id}`)
      .set(authHeader(a))
      .send({ content: "back" })
      .expect(400);
  });

  it("can't edit once the other person has blocked you", async () => {
    const { a, b, message } = await setup();
    await request(app).post(`/api/users/block/${a._id}`).set(authHeader(b)).expect(200);
    await request(app)
      .patch(`/api/messages/${message._id}`)
      .set(authHeader(a))
      .send({ content: "sneaky" })
      .expect(403);
  });
});

describe("message types (S2)", () => {
  it("clients can't send system messages", async () => {
    const { a, chat } = await setup();
    await request(app)
      .post(`/api/chats/${chat._id}/messages`)
      .set(authHeader(a))
      .send({ content: "Admin removed you", type: "system" })
      .expect(422);
  });
});
