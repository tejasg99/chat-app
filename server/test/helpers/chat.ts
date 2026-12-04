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
