import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { Chat } from "../../models/chat.model.ts";
import { User } from "../../models/user.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { allowGroupAdds, authHeader, createGroupChat, listMessages } from "../helpers/chat.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import type { ChatDTO, NewMessagePayload } from "../../types/index.ts";

// Milestone 4: group management rules and the system messages they leave.

useTestDb();
const { connect, waitFor } = useSocketServer();

const users = (n: number): Promise<TestUser[]> =>
  Promise.all(Array.from({ length: n }, () => createTestUser()));

const systemEvents = async (user: TestUser, chatId: string) =>
  (await listMessages(user, chatId)).filter((m) => m.type === "system").map((m) => m.system?.event);

describe("creating a group", () => {
  it("posts a 'created' system message that doesn't count as unread", async () => {
    const [a, b, c] = await users(3);
    const group = await createGroupChat(a, [b, c], "Weekend");

    const messages = await listMessages(b, group._id);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: "system",
      content: `${a.name} created the group "Weekend"`,
      system: { event: "group_created", actor: { _id: a._id, name: a.name }, value: "Weekend" },
    });

    const res = await request(app).get("/api/chats").set(authHeader(b)).expect(200);
    expect(res.body.data[0].unreadCount).toBe(0);
  });

  it("rejects members that don't exist", async () => {
    const [a, b] = await users(2);
    const res = await request(app)
      .post("/api/chats/group")
      .set(authHeader(a))
      .send({ name: "Team", members: [b._id, "64b000000000000000000000"] });
    expect(res.status).toBe(400);
  });

  it("rejects people who blocked the creator", async () => {
    const [a, b, c] = await users(3);
    await request(app).post(`/api/users/block/${a._id}`).set(authHeader(c)).expect(200);
    const res = await request(app)
      .post("/api/chats/group")
      .set(authHeader(a))
      .send({ name: "Team", members: [b._id, c._id] });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain(c.name);
  });
});

describe("adding members", () => {
  it("only admins can add, and only real people", async () => {
    const [a, b, c, d] = await users(4);
    const group = await createGroupChat(a, [b, c]);

    await request(app)
      .post(`/api/chats/${group._id}/members`)
      .set(authHeader(b))
      .send({ members: [d._id] })
      .expect(403);

    await request(app)
      .post(`/api/chats/${group._id}/members`)
      .set(authHeader(a))
      .send({ members: ["64b000000000000000000000"] })
      .expect(400);

    await allowGroupAdds(d);
    await request(app)
      .post(`/api/chats/${group._id}/members`)
      .set(authHeader(a))
      .send({ members: [d._id] })
      .expect(200);
    expect(await systemEvents(a, group._id)).toEqual(["group_created", "member_added"]);
  });

  it("stops at 50 members", async () => {
    const [a, b, c] = await users(3);
    const group = await createGroupChat(a, [b, c]);
    // Fill the group up to 49 directly; the 50th fits, the 51st doesn't
    const filler = await User.insertMany(
      Array.from({ length: 46 }, (_, i) => ({ name: `Filler ${i}`, email: `filler${i}@x.io` })),
    );
    await Chat.updateOne(
      { _id: group._id },
      { $push: { members: { $each: filler.map((u) => u._id) } } },
    );

    const [d, e] = await users(2);
    await request(app)
      .post(`/api/chats/${group._id}/members`)
      .set(authHeader(a))
      .send({ members: [d._id, e._id] })
      .expect(400);
    await request(app)
      .post(`/api/chats/${group._id}/members`)
      .set(authHeader(a))
      .send({ members: [d._id] })
      .expect(200);
  });
});

describe("renaming", () => {
  it("admins rename; members see chat:updated and a system message", async () => {
    const [a, b, c] = await users(3);
    const group = await createGroupChat(a, [b, c]);
    const sb = await connect(b);

    await request(app)
      .patch(`/api/chats/${group._id}`)
      .set(authHeader(b))
      .send({ name: "Nope" })
      .expect(403);

    const updated = waitFor<ChatDTO>(sb, "chat:updated");
    const notice = waitFor<NewMessagePayload>(sb, "message:new");
    await request(app)
      .patch(`/api/chats/${group._id}`)
      .set(authHeader(a))
      .send({ name: "  New name  " })
      .expect(200);

    expect((await updated).name).toBe("New name");
    expect((await notice).system).toMatchObject({ event: "group_renamed", value: "New name" });
  });

  it("validates the name", async () => {
    const [a, b, c] = await users(3);
    const group = await createGroupChat(a, [b, c]);
    await request(app)
      .patch(`/api/chats/${group._id}`)
      .set(authHeader(a))
      .send({ name: "x" })
      .expect(422);
  });
});

describe("admins", () => {
  it("promotes and demotes, but never removes the last admin", async () => {
    const [a, b, c] = await users(3);
    const group = await createGroupChat(a, [b, c]);
    const base = `/api/chats/${group._id}/admins`;

    // Members can't promote
    await request(app).put(`${base}/${c._id}`).set(authHeader(b)).expect(403);

    // The only admin can't step down
    await request(app).delete(`${base}/${a._id}`).set(authHeader(a)).expect(400);

    const promoted = await request(app).put(`${base}/${b._id}`).set(authHeader(a)).expect(200);
    expect(promoted.body.data.admins).toEqual(expect.arrayContaining([a._id, b._id]));

    // Now there are two, so a can step down
    const demoted = await request(app).delete(`${base}/${a._id}`).set(authHeader(a)).expect(200);
    expect(demoted.body.data.admins).toEqual([b._id]);

    expect(await systemEvents(c, group._id)).toEqual([
      "group_created",
      "admin_promoted",
      "admin_demoted",
    ]);
  });
});

describe("removing and leaving (B14)", () => {
  it("admins remove members; members can't remove others", async () => {
    const [a, b, c] = await users(3);
    const group = await createGroupChat(a, [b, c]);
    const sc = await connect(c);

    await request(app)
      .delete(`/api/chats/${group._id}/members/${c._id}`)
      .set(authHeader(b))
      .expect(403);

    const removed = waitFor<{ chatId: string }>(sc, "chat:removed");
    await request(app)
      .delete(`/api/chats/${group._id}/members/${c._id}`)
      .set(authHeader(a))
      .expect(200);
    expect(await removed).toEqual({ chatId: group._id });

    // The removed member is out of the room: later messages don't reach them
    const missed = waitFor(sc, "message:new", 400).then(
      () => "received",
      () => "nothing",
    );
    await request(app)
      .post(`/api/chats/${group._id}/messages`)
      .set(authHeader(a))
      .send({ content: "after removal" })
      .expect(201);
    expect(await missed).toBe("nothing");

    expect(await systemEvents(a, group._id)).toEqual(["group_created", "member_removed"]);
  });

  it("when the last admin leaves, the longest-standing member becomes admin", async () => {
    const [a, b, c] = await users(3);
    const group = await createGroupChat(a, [b, c]);

    const res = await request(app)
      .delete(`/api/chats/${group._id}/members/${a._id}`)
      .set(authHeader(a))
      .expect(200);
    // They left, so it's not theirs to see any more
    expect(res.body.data).toBeNull();
    const list = await request(app).get("/api/chats").set(authHeader(c)).expect(200);
    expect(list.body.data[0].admins).toEqual([b._id]);

    const messages = await listMessages(b, group._id);
    expect(messages.map((m) => m.system?.event)).toEqual([
      "group_created",
      "member_left",
      "admin_assigned",
    ]);
    expect(messages[2].system?.actor._id).toBe(b._id);
  });

  it("closes the group when the last person leaves", async () => {
    const [a, b, c] = await users(3);
    const group = await createGroupChat(a, [b, c]);
    for (const u of [b, c, a]) {
      await request(app)
        .delete(`/api/chats/${group._id}/members/${u._id}`)
        .set(authHeader(u))
        .expect(200);
    }
    const chat = await Chat.findById(group._id).lean();
    expect(chat?.isActive).toBe(false);
  });
});
