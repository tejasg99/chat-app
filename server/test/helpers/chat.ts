import request from "supertest";
import app from "../../app.ts";
import { User } from "../../models/user.model.ts";
import type { TestUser } from "./auth.ts";
import type { ChatDTO } from "../../types/index.ts";

/** Opens a direct chat through the API. Between strangers that's a message request. */
export const requestDirectChat = async (a: TestUser, b: TestUser): Promise<ChatDTO> => {
  const res = await request(app)
    .post("/api/chats/direct")
    .set("Authorization", `Bearer ${a.accessToken}`)
    .send({ targetUserId: b._id });
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`create chat failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
};

/** A direct chat both people are in: opened by `a` and, if it's a request, accepted by `b`. */
export const createDirectChat = async (a: TestUser, b: TestUser): Promise<ChatDTO> => {
  const chat = await requestDirectChat(a, b);
  if (!chat.request) return chat;
  const accepted = await request(app).post(`/api/chats/${chat._id}/accept`).set(authHeader(b));
  if (accepted.status !== 200) throw new Error(`accept failed: ${accepted.status}`);
  const res = await request(app).get(`/api/chats/${chat._id}`).set(authHeader(a));
  return res.body.data;
};

/** Lets strangers add these users to groups, so tests about groups needn't handle invites. */
export const allowGroupAdds = async (...users: Pick<TestUser, "_id">[]): Promise<void> => {
  await User.updateMany(
    { _id: { $in: users.map((u) => u._id) } },
    { $set: { "privacy.groups": "everyone" } },
  );
};

export const authHeader = (user: Pick<TestUser, "accessToken">) => ({
  Authorization: `Bearer ${user.accessToken}`,
});

/** Creates a group owned by `owner` through the API, with everyone in it straight away. */
export const createGroupChat = async (
  owner: TestUser,
  members: TestUser[],
  name = "Team",
): Promise<ChatDTO> => {
  await allowGroupAdds(...members);
  const res = await request(app)
    .post("/api/chats/group")
    .set(authHeader(owner))
    .send({ name, members: members.map((m) => m._id) });
  if (res.status !== 201) {
    throw new Error(`create group failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
};

/** Messages in a chat, oldest first. */
export const listMessages = async (user: TestUser, chatId: string) => {
  const res = await request(app).get(`/api/chats/${chatId}/messages`).set(authHeader(user));
  if (res.status !== 200) throw new Error(`list messages failed: ${res.status}`);
  return [...res.body.data.messages].reverse() as import("../../types/index.ts").MessageDTO[];
};
