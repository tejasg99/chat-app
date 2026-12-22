import { describe, expect, it } from "vitest";
import request from "supertest";
import type { Socket } from "socket.io-client";
import app from "../../app.ts";
import { User } from "../../models/user.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat, createGroupChat, listMessages } from "../helpers/chat.ts";
import { sleep, useSocketServer } from "../helpers/sockets.ts";
import type {
  ChatDTO,
  MessageDTO,
  NewMessagePayload,
  PrivacySettings,
  PublicUserDTO,
  UserProfileDTO,
} from "../../types/index.ts";

// Milestone 13: who sees what about whom (S20, S21), over REST and over the socket.

useTestDb();
const { connect, waitFor, record } = useSocketServer();

const AVATAR = "https://res.cloudinary.com/demo/image/upload/v1/chat-app/avatars/subject.png";

const setPrivacy = (user: TestUser, settings: Partial<PrivacySettings>) =>
  request(app).patch("/api/users/me/privacy").set(authHeader(user)).send(settings).expect(200);
const block = (by: TestUser, target: TestUser) =>
  request(app).post(`/api/users/block/${target._id}`).set(authHeader(by)).expect(200);
const profileOf = async (subject: TestUser, viewer: TestUser): Promise<UserProfileDTO> =>
  (await request(app).get(`/api/users/${subject._id}`).set(authHeader(viewer)).expect(200)).body
    .data;
const chatsOf = async (user: TestUser): Promise<ChatDTO[]> =>
  (await request(app).get("/api/chats").set(authHeader(user)).expect(200)).body.data;
const say = async (from: TestUser, chatId: string, content = "hi"): Promise<MessageDTO> =>
  (
    await request(app)
      .post(`/api/chats/${chatId}/messages`)
      .set(authHeader(from))
      .send({ content })
      .expect(201)
  ).body.data;
const readAs = (user: TestUser, chatId: string) =>
  request(app).patch(`/api/chats/${chatId}/messages/read`).set(authHeader(user)).expect(200);

/** Everything a socket hears, by event name. */
const listen = (socket: Socket) => {
  const heard: { event: string; data: unknown }[] = [];
  socket.onAny((event: string, data: unknown) => heard.push({ event, data }));
  return {
    heard,
    about: (userId: string, ...events: string[]) =>
      heard.filter((h) => events.includes(h.event) && JSON.stringify(h.data).includes(userId)),
  };
};

// ─── The matrix ───────────────────────────────────────────────────────────────

type Field = "last seen" | "online" | "avatar" | "typing" | "read receipt" | "delivery";
type Viewer = "stranger" | "contact" | "blocked" | "blocker";

/** What each viewer gets of a subject with default settings */
const DEFAULTS: Record<Viewer, Record<Field, boolean>> = {
  stranger: {
    "last seen": false,
    online: false,
    avatar: true,
    typing: false,
    "read receipt": false,
    delivery: false,
  },
  contact: {
    "last seen": true,
    online: true,
    avatar: true,
    typing: true,
    "read receipt": true,
    delivery: true,
  },
  // The subject blocked them
  blocked: {
    "last seen": false,
    online: false,
    avatar: false,
    typing: false,
    "read receipt": false,
    delivery: false,
  },
  // They blocked the subject, and can still see who that is
  blocker: {
    "last seen": false,
    online: false,
    avatar: true,
    typing: false,
    "read receipt": false,
    delivery: false,
  },
};

const setup = async (viewerIs: Viewer) => {
  const [subject, viewer, third] = await Promise.all([
    createTestUser({ name: "Subject" }),
    createTestUser({ name: "Viewer" }),
    createTestUser(),
  ]);
  await User.updateOne({ _id: subject._id }, { avatar: AVATAR });
  if (viewerIs === "stranger") return { subject, viewer, chats: [] as string[] };

  // A direct chat and a group, since a block has to hold in shared groups too
  const direct = await createDirectChat(viewer, subject);
  const group = await createGroupChat(third, [viewer, subject]);
  await say(viewer, direct._id, "from the viewer");
  await say(viewer, group._id, "from the viewer");
  await say(subject, group._id, "from the subject");
  if (viewerIs === "blocked") await block(subject, viewer);
  if (viewerIs === "blocker") await block(viewer, subject);
  return { subject, viewer, chats: [direct._id, group._id] };
};

describe.each(Object.entries(DEFAULTS) as [Viewer, Record<Field, boolean>][])(
  "a %s, with default settings",
  (viewerIs, sees) => {
    it("over REST", async () => {
      const { subject, viewer, chats } = await setup(viewerIs);
      const online = await connect(subject);
      for (const id of chats) await readAs(subject, id);

      const profile = await profileOf(subject, viewer);
      expect("lastSeen" in profile).toBe(sees["last seen"]);
      expect(profile.isOnline).toBe(sees.online ? true : undefined);
      expect(profile.avatar).toBe(sees.avatar ? AVATAR : "");
      expect("createdAt" in profile).toBe(viewerIs === "contact");

      const list = await chatsOf(viewer);
      expect(list).toHaveLength(chats.length);
      for (const chat of list) {
        const member = chat.members.find((m) => m._id === subject._id)!;
        expect("lastSeen" in member).toBe(sees["last seen"]);
        expect(member.isOnline).toBe(sees.online ? true : undefined);
        expect(member.avatar).toBe(sees.avatar ? AVATAR : "");
        const state = chat.readStates.find((s) => s.user === subject._id)!;
        expect("lastReadAt" in state).toBe(sees["read receipt"]);
        expect("lastDeliveredAt" in state).toBe(sees.delivery);
        for (const m of await listMessages(viewer, chat._id)) {
          if (m.sender._id === subject._id) expect(m.sender.avatar).toBe(sees.avatar ? AVATAR : "");
        }
      }

      const [found] = (
        await request(app)
          .get("/api/users/search")
          .query({ q: "Subject" })
          .set(authHeader(viewer))
          .expect(200)
      ).body.data as PublicUserDTO[];
      if (viewerIs === "blocked" || viewerIs === "blocker") {
        expect(found).toBeUndefined();
      } else {
        expect("lastSeen" in found).toBe(sees["last seen"]);
        expect(found.isOnline).toBe(sees.online ? true : undefined);
      }
      online.close();
    });

    it("over the socket", async () => {
      const { subject, viewer, chats } = await setup(viewerIs);
      const sv = await connect(viewer);
      const { heard, about } = listen(sv);

      const ss = await connect(subject);
      await sleep(80);
      expect(about(subject._id, "user:online").length > 0).toBe(sees.online);
      expect(about(subject._id, "chat:delivered").length > 0).toBe(sees.delivery);

      for (const chatId of chats) ss.emit("typing:start", { chatId });
      for (const id of chats) await readAs(subject, id);
      await sleep(80);
      expect(about(subject._id, "typing:start")).toHaveLength(sees.typing ? chats.length : 0);
      expect(about(subject._id, "chat:read")).toHaveLength(sees["read receipt"] ? chats.length : 0);

      // Group messages still flow both ways after a block; what's hidden stays hidden
      if (chats.length) {
        const own = waitFor<NewMessagePayload>(sv, "message:new");
        await say(viewer, chats[1], "anyone here?");
        expect((await own).deliveredTo.includes(subject._id)).toBe(sees.delivery);
        const theirs = waitFor<NewMessagePayload>(sv, "message:new");
        await say(subject, chats[1], "yes");
        expect((await theirs).sender.avatar).toBe(sees.avatar ? AVATAR : "");
        await request(app)
          .patch(`/api/chats/${chats[1]}/messages/read`)
          .set(authHeader(viewer))
          .expect(200);
      }

      ss.close();
      await sleep(250); // the grace period before someone counts as offline
      expect(about(subject._id, "user:offline").length > 0).toBe(sees["last seen"]);

      // Nothing got through under another name
      if (!sees.avatar) expect(JSON.stringify(heard)).not.toContain(AVATAR);
      if (!sees["last seen"]) expect(JSON.stringify(heard)).not.toContain('"lastSeen"');
    });
  },
);

// ─── Blocking while connected (S20) ───────────────────────────────────────────

describe("blocking someone who is online", () => {
  it("takes away what each could see at once, and an unblock gives it back", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await User.updateOne({ _id: a._id }, { avatar: AVATAR });
    const chat = await createDirectChat(a, b);
    const [sa, sb] = [await connect(a), await connect(b)];

    const hidden = Promise.all([
      waitFor<{ userId: string }>(sa, "user:hidden"),
      waitFor<{ userId: string }>(sb, "user:hidden"),
    ]);
    const updated = waitFor<ChatDTO>(sb, "chat:updated");
    await block(a, b);
    expect((await hidden).map((h) => h.userId)).toEqual([b._id, a._id]);
    const seen = (await updated).members.find((m) => m._id === a._id)!;
    expect(seen).toEqual({ _id: a._id, name: a.name, avatar: "" });

    // A new photo isn't news to them either
    await User.updateOne({ _id: a._id }, { avatar: `${AVATAR}?2` });
    expect(JSON.stringify([await chatsOf(b), await profileOf(a, b)])).not.toContain(AVATAR);

    const back = waitFor<{ userId: string }>(sb, "user:online");
    await request(app).delete(`/api/users/block/${b._id}`).set(authHeader(a)).expect(200);
    expect((await back).userId).toBe(a._id);
    expect((await chatsOf(b))[0]._id).toBe(chat._id);
  });

  it("lists who you blocked without the photo of anyone who blocked you", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await User.updateOne({ _id: b._id }, { avatar: AVATAR });
    await block(a, b);
    const list = async () =>
      (await request(app).get("/api/users/me/blocked").set(authHeader(a)).expect(200)).body.data;
    expect((await list())[0].avatar).toBe(AVATAR);
    await block(b, a);
    expect((await list())[0].avatar).toBe("");
  });
});

// ─── The settings ─────────────────────────────────────────────────────────────

describe("PATCH /users/me/privacy", () => {
  it("changes only what's given, keeps the rest at its default, and tells other tabs", async () => {
    const a = await createTestUser();
    const other = await connect(a);
    const told = waitFor<{ privacy: PrivacySettings }>(other, "user:privacy");

    const res = await setPrivacy(a, { typing: false });
    const expected: PrivacySettings = {
      lastSeen: "contacts",
      readReceipts: true,
      typing: false,
      messages: "everyone",
      groups: "contacts",
      findableByEmail: true,
      defaultTimer: 0,
    };
    expect(res.body.data.privacy).toEqual(expected);
    expect((await told).privacy).toEqual(expected);
    const me = await request(app).get("/api/users/me").set(authHeader(a)).expect(200);
    expect(me.body.data.privacy).toEqual(expected);
  });

  it.each([
    [{}],
    [{ lastSeen: "friends" }],
    [{ readReceipts: "no" }],
    [{ role: "admin" }],
    [{ typing: false, isBlocked: false }],
  ])("refuses %j", async (body) => {
    const a = await createTestUser();
    await request(app).patch("/api/users/me/privacy").set(authHeader(a)).send(body).expect(422);
  });

  it("never shows anyone else's settings", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await setPrivacy(b, { readReceipts: false });
    const chat = await createDirectChat(a, b);
    await say(b, chat._id);
    const everything = [await profileOf(b, a), await chatsOf(a), await listMessages(a, chat._id)];
    expect(JSON.stringify(everything)).not.toMatch(/privacy|readReceipts|blockedUsers/);
  });
});

describe("last seen and online", () => {
  it("everyone: strangers see it too", async () => {
    const [a, stranger] = await Promise.all([createTestUser(), createTestUser()]);
    await setPrivacy(a, { lastSeen: "everyone" });
    expect(await profileOf(a, stranger)).toHaveProperty("lastSeen");
  });

  it("nobody: contacts lose it at once, and you lose theirs", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await createDirectChat(a, b);
    const [sa, sb] = [await connect(a), await connect(b)];
    const hidden = waitFor<{ userId: string }>(sb, "user:hidden");
    const mine = waitFor<{ online: string[] }>(sa, "presence:snapshot");
    await setPrivacy(a, { lastSeen: "nobody" });
    expect((await hidden).userId).toBe(a._id);
    expect((await mine).online).toEqual([]);

    for (const [subject, viewer] of [
      [a, b],
      [b, a],
    ]) {
      expect(await profileOf(subject, viewer)).not.toHaveProperty("lastSeen");
      const [chat] = await chatsOf(viewer);
      expect(chat.members.find((m) => m._id === subject._id)).not.toHaveProperty("isOnline");
      const state = chat.readStates.find((s) => s.user === subject._id)!;
      // Being delivered to means being online
      expect(state).not.toHaveProperty("lastDeliveredAt");
    }

    const back = waitFor<{ userId: string }>(sb, "user:online");
    await setPrivacy(a, { lastSeen: "contacts" });
    expect((await back).userId).toBe(a._id);
  });
});

describe("read receipts off", () => {
  it.each(["the reader", "the sender"])(
    "hides them both ways when %s turns them off",
    async (who) => {
      const [sender, reader] = await Promise.all([createTestUser(), createTestUser()]);
      const chat = await createDirectChat(sender, reader);
      await setPrivacy(who === "the reader" ? reader : sender, { readReceipts: false });
      const ss = await connect(sender);
      const otherTab = await connect(reader);
      const receipts = record(ss, "chat:read");
      const own = waitFor(otherTab, "chat:read");

      await say(sender, chat._id);
      await readAs(reader, chat._id);
      await own; // the reader's other tabs still clear the badge
      await sleep(50);
      // The sender's own mark moves when they send, without an event
      expect(receipts).toEqual([]);
      for (const [viewer, subject] of [
        [sender, reader],
        [reader, sender],
      ]) {
        const state = (await chatsOf(viewer))[0].readStates.find((s) => s.user === subject._id);
        expect(state).not.toHaveProperty("lastReadAt");
      }
    },
  );
});

describe("typing off", () => {
  it("isn't shown to anyone, and doesn't cost you seeing others type", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    await setPrivacy(a, { typing: false });
    const [sa, sb] = [await connect(a), await connect(b)];
    const seen = record(sb, "typing:start");
    const theirs = waitFor<{ userId: string }>(sa, "typing:start");
    sa.emit("typing:start", { chatId: chat._id });
    sb.emit("typing:start", { chatId: chat._id });
    expect((await theirs).userId).toBe(b._id);
    await sleep(50);
    expect(seen).toEqual([]);
  });
});

// ─── Search (S22) ─────────────────────────────────────────────────────────────

describe("finding someone by email", () => {
  const search = async (who: TestUser, q: string): Promise<PublicUserDTO[]> =>
    (await request(app).get("/api/users/search").query({ q }).set(authHeader(who)).expect(200)).body
      .data;

  it("takes the whole address, in any case, and the owner's permission", async () => {
    const [a, b] = await Promise.all([
      createTestUser(),
      createTestUser({ name: "Quiet Person", email: "jane.doe@acme-corp.com" }),
    ]);
    expect((await search(a, "Jane.Doe@ACME-corp.com")).map((u) => u._id)).toEqual([b._id]);
    for (const part of [
      "jane",
      "jane.doe",
      "acme",
      "acme-corp.com",
      "jane.doe@acme-corp",
      "@acme",
    ]) {
      expect(await search(a, part), part).toEqual([]);
    }

    await setPrivacy(b, { findableByEmail: false });
    expect(await search(a, "jane.doe@acme-corp.com")).toEqual([]);
    expect(await search(a, "Quiet")).toHaveLength(1);
  });
});

describe("signing out", () => {
  it("has the browser drop what it kept, but not the cookies", async () => {
    const [a, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const responses = [
      await request(app).post("/api/auth/logout").set("Cookie", a.refreshCookie).expect(200),
      await request(app).post("/api/auth/logout-all").set(authHeader(b)).expect(200),
      await request(app)
        .delete("/api/users/me")
        .set(authHeader(c))
        .send({ password: c.password })
        .expect(200),
    ];
    for (const res of responses) {
      expect(res.headers["clear-site-data"]).toBe('"cache", "storage"');
    }
  });
});
