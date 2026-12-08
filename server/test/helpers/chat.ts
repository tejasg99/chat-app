import request from "supertest";
import app from "../../app.ts";
import type { TestUser } from "./auth.ts";
import type { ChatDTO } from "../../types/index.ts";

/** Opens (or fetches) a direct chat between two users through the API. */
export const createDirectChat = async (a: TestUser, b: TestUser): Promise<ChatDTO> => {
  const res = await request(app)
    .post("/api/chats/direct")
    .set("Authorization", `Bearer ${a.accessToken}`)
    .send({ targetUserId: b._id });
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`create chat failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
};

export const authHeader = (user: Pick<TestUser, "accessToken">) => ({
  Authorization: `Bearer ${user.accessToken}`,
});

/** Creates a group owned by `owner` through the API. */
export const createGroupChat = async (
  owner: TestUser,
  members: TestUser[],
  name = "Team",
): Promise<ChatDTO> => {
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
