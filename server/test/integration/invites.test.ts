import { describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import {
  allowGroupAdds,
  authHeader,
  createDirectChat,
  createGroupChat,
  listMessages,
} from "../helpers/chat.ts";
import { sleep, useSocketServer } from "../helpers/sockets.ts";
import type { ChatDTO, GroupInviteDTO, MessageDTO, ReactionDTO } from "../../types/index.ts";

// Milestone 13 (S27): group invites, and history from when you joined.

useTestDb();
const { connect, waitFor, record } = useSocketServer();

const users = (n: number) => Promise.all(Array.from({ length: n }, () => createTestUser()));
const call = (
  method: "get" | "post" | "patch" | "delete",
  who: TestUser,
  path: string,
  body = {},
) => request(app)[method](`/api${path}`).set(authHeader(who)).send(body);
const invitesOf = async (who: TestUser): Promise<GroupInviteDTO[]> =>
  (await call("get", who, "/chats/invites").expect(200)).body.data;
const chatFor = async (who: TestUser, chatId: string): Promise<ChatDTO> =>
  (await call("get", who, `/chats/${chatId}`).expect(200)).body.data;
const say = async (who: TestUser, chatId: string, content: string, replyTo?: string) =>
  (await call("post", who, `/chats/${chatId}/messages`, { content, replyTo }).expect(201)).body
    .data as MessageDTO;

describe("creating a group with strangers", () => {
  it("adds contacts, invites the rest, and shows the invited nothing of the inside", async () => {
    const [owner, contact, stranger] = await users(3);
    await createDirectChat(owner, contact);
    const socket = await connect(stranger);
    const invited = waitFor<GroupInviteDTO>(socket, "invite:new");
    const chats = record(socket, "chat:new");

    const res = await call("post", owner, "/chats/group", {
      name: "Hike",
      members: [contact._id, stranger._id],
    }).expect(201);
    const group: ChatDTO = res.body.data;
    expect(group.members.map((m) => m._id)).toEqual([owner._id, contact._id]);
    expect(group.invited?.map((u) => u._id)).toEqual([stranger._id]);

    const invite = {
      chatId: group._id,
      name: "Hike",
      avatar: "",
      memberCount: 2,
      invitedBy: { _id: owner._id, name: owner.name, avatar: "" },
      at: expect.any(String),
    };
    expect(await invited).toEqual(invite);
    expect(await invitesOf(stranger)).toEqual([invite]);
    expect(chats).toEqual([]);
    await call("get", stranger, `/chats/${group._id}`).expect(403);
    await call("get", stranger, `/chats/${group._id}/messages`).expect(403);
    // Who hasn't answered is for admins
    expect(await chatFor(contact, group._id)).not.toHaveProperty("invited");
  });
});

const groupInviting = async () => {
  const [owner, member, guest] = await users(3);
  const group = await createGroupChat(owner, [member, await createTestUser()]);
  await call("post", owner, `/chats/${group._id}/members`, { members: [guest._id] }).expect(200);
  return { owner, member, guest, chatId: group._id };
};

describe("answering an invite", () => {
  it("accepting joins, once, and says so in the group", async () => {
    const { owner, guest, chatId } = await groupInviting();
    const [so, sg] = [await connect(owner), await connect(guest)];
    const joined = waitFor<ChatDTO>(sg, "chat:new");
    const gone = waitFor<{ chatId: string }>(sg, "invite:removed");
    const seen = waitFor<ChatDTO>(so, "chat:updated");

    const order: string[] = [];
    sg.onAny((event: string) => order.push(event));
    await call("post", guest, `/chats/${chatId}/invite/accept`).expect(200);
    expect((await joined)._id).toBe(chatId);
    expect(await gone).toEqual({ chatId });
    // Clients tell joining from being added by the invite still being there
    expect(order.slice(0, 2)).toEqual(["chat:new", "invite:removed"]);
    expect(await seen).toMatchObject({ invited: [] });
    expect((await listMessages(owner, chatId)).at(-1)?.system).toMatchObject({
      event: "member_joined",
      actor: { _id: guest._id },
    });
    expect(await invitesOf(guest)).toEqual([]);
    await call("post", guest, `/chats/${chatId}/invite/accept`).expect(404);

    // Their sockets are in the room
    const live = waitFor<MessageDTO>(sg, "message:new");
    await say(owner, chatId, "welcome");
    await live;
  });

  it("declining leaves no trace in the conversation, and they can be asked again", async () => {
    const { owner, guest, chatId } = await groupInviting();
    await call("delete", guest, `/chats/${chatId}/invite`).expect(200);
    await call("delete", guest, `/chats/${chatId}/invite`).expect(404);
    await call("post", guest, `/chats/${chatId}/invite/accept`).expect(404);
    expect((await listMessages(owner, chatId)).map((m) => m.system?.event)).toEqual([
      "group_created",
    ]);
    await call("post", owner, `/chats/${chatId}/members`, { members: [guest._id] }).expect(200);
    expect(await invitesOf(guest)).toHaveLength(1);
  });

  it("only works for whoever was invited", async () => {
    const { chatId } = await groupInviting();
    const stranger = await createTestUser();
    await call("post", stranger, `/chats/${chatId}/invite/accept`).expect(404);
    await call("delete", stranger, `/chats/${chatId}/invite`).expect(404);
  });
});

describe("taking an invite back", () => {
  it("is for admins", async () => {
    const { owner, member, guest, chatId } = await groupInviting();
    const sg = await connect(guest);
    await call("delete", member, `/chats/${chatId}/members/${guest._id}`).expect(403);
    const gone = waitFor(sg, "invite:removed");
    const res = await call("delete", owner, `/chats/${chatId}/members/${guest._id}`).expect(200);
    expect(res.body.data.invited).toEqual([]);
    await gone;
    expect(await invitesOf(guest)).toEqual([]);
  });

  it.each(["the guest blocks the inviter", "the inviter blocks the guest"])(
    "happens when %s",
    async (who) => {
      const { owner, guest } = await groupInviting();
      const [by, target] = who.startsWith("the guest") ? [guest, owner] : [owner, guest];
      await call("post", by, `/users/block/${target._id}`).expect(200);
      expect(await invitesOf(guest)).toEqual([]);
    },
  );

  it("happens when the inviter's account is deleted", async () => {
    const { owner, guest } = await groupInviting();
    await call("delete", owner, "/users/me", { password: owner.password }).expect(200);
    expect(await invitesOf(guest)).toEqual([]);
  });

  it("happens when the group closes", async () => {
    const [owner, g1, g2] = await users(3);
    const res = await call("post", owner, "/chats/group", {
      name: "Empty",
      members: [g1._id, g2._id],
    }).expect(201);
    await call("delete", owner, `/chats/${res.body.data._id}/members/${owner._id}`).expect(200);
    expect(await invitesOf(g1)).toEqual([]);
  });
});

it("asking the same person twice is refused, and allowed adds clear the invite", async () => {
  const { owner, guest, chatId } = await groupInviting();
  const add = () => call("post", owner, `/chats/${chatId}/members`, { members: [guest._id] });
  await add().expect(400);
  await allowGroupAdds(guest);
  const res = await add().expect(200);
  expect(res.body.data.members.map((m: { _id: string }) => m._id)).toContain(guest._id);
  expect(res.body.data.invited).toEqual([]);
  expect(await invitesOf(guest)).toEqual([]);
});

// ─── History ──────────────────────────────────────────────────────────────────

describe("what someone who joins later sees", () => {
  const withLateMember = async (hideHistory?: boolean) => {
    const [owner, member, late] = await users(3);
    const group = await createGroupChat(owner, [member, await createTestUser()]);
    const chatId = group._id;
    if (hideHistory !== undefined) {
      const res = await call("patch", owner, `/chats/${chatId}`, { hideHistory }).expect(200);
      expect(res.body.data.hideHistory).toBe(hideHistory);
    }
    const old = await say(owner, chatId, "before you came");
    await sleep(5);
    await allowGroupAdds(late);
    await call("post", owner, `/chats/${chatId}/members`, { members: [late._id] }).expect(200);
    return { owner, member, late, chatId, old };
  };

  it("starts when they joined, by default, in every way in", async () => {
    const { owner, member, late, chatId, old } = await withLateMember();
    const page = await call("get", late, `/chats/${chatId}/messages`).expect(200);
    expect(page.body.data.messages.map((m: MessageDTO) => m.system?.event)).toEqual([
      "member_added",
    ]);
    expect(page.body.data.total).toBe(1);
    expect((await listMessages(member, chatId)).map((m) => m.content)).toContain("before you came");

    // Quoting it, reacting to it, replying to it
    const reply = await say(owner, chatId, "see above", old._id);
    const seen = (await listMessages(late, chatId)).find((m) => m._id === reply._id)!;
    expect(seen.replyTo).toMatchObject({ hidden: true, content: "", sender: { name: "" } });
    await call("post", late, `/messages/${old._id}/reactions`, { emoji: "👍" }).expect(404);
    await call("post", late, `/chats/${chatId}/messages`, {
      content: "what was that?",
      replyTo: old._id,
    }).expect(400);

    // Changes to it
    const sl = await connect(late);
    const heard: string[] = [];
    sl.onAny((event: string) => heard.push(event));
    const sm = await connect(member);
    const reactions = waitFor<{ reactions: ReactionDTO[] }>(sm, "message:reaction");
    const deleted = waitFor(sm, "message:deleted");
    await call("post", owner, `/messages/${old._id}/reactions`, { emoji: "👍" }).expect(200);
    await call("patch", owner, `/messages/${old._id}`, { content: "edited" }).expect(200);
    await call("delete", owner, `/messages/${old._id}`).expect(200);
    await Promise.all([reactions, deleted]);
    await sleep(50);
    expect(heard.filter((e) => e.startsWith("message:"))).toEqual([]);
  });

  it("is everything when the group shows its history", async () => {
    const { late, chatId } = await withLateMember(false);
    expect((await listMessages(late, chatId)).map((m) => m.content)).toContain("before you came");
  });

  it("only admins choose, and turning it on later hides nothing already seen", async () => {
    const { owner, member, late, chatId } = await withLateMember(false);
    await call("patch", member, `/chats/${chatId}`, { hideHistory: true }).expect(403);
    await call("patch", owner, `/chats/${chatId}`, {}).expect(422);
    await call("patch", owner, `/chats/${chatId}`, { hideHistory: true }).expect(200);
    expect((await listMessages(late, chatId)).map((m) => m.content)).toContain("before you came");
  });
});
