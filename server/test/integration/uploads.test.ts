import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { createDirectChat } from "../helpers/chat.ts";

// Pretend Cloudinary is configured and stub the upload itself.
vi.mock("../../config/env.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/env.ts")>();
  return { ...actual, features: { ...actual.features, uploads: true } };
});
vi.mock("../../services/upload.service.ts", () => ({
  uploadAvatarService: vi.fn(async () => ({
    url: "https://res.cloudinary.com/demo/avatars/new.png",
    publicId: "avatars/new",
    width: 400,
    height: 400,
  })),
  uploadImageService: vi.fn(async () => ({
    url: "https://res.cloudinary.com/demo/messages/photo.png",
    publicId: "messages/photo",
    width: 1200,
    height: 800,
  })),
}));

useTestDb();

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.accessToken}` });
const png = Buffer.from("fake image bytes");

describe("POST /users/me/avatar (B3)", () => {
  it("returns the full updated user, not just the avatar", async () => {
    const user = await createTestUser({ name: "Avatar Person" });
    const res = await request(app)
      .post("/api/users/me/avatar")
      .set(auth(user))
      .attach("avatar", png, { filename: "a.png", contentType: "image/png" });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      _id: user._id,
      name: "Avatar Person",
      email: user.email,
      avatar: "https://res.cloudinary.com/demo/avatars/new.png",
    });
  });
});

describe("POST /chats/:chatId/messages/image (B2, B19)", () => {
  it("stores the image size and keeps the reply target", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    const parent = await request(app)
      .post(`/api/chats/${chat._id}/messages`)
      .set(auth(b))
      .send({ content: "send a pic" });

    const res = await request(app)
      .post(`/api/chats/${chat._id}/messages/image`)
      .set(auth(a))
      .field("replyTo", parent.body.data._id)
      .attach("image", png, { filename: "p.png", contentType: "image/png" });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      type: "image",
      content: "https://res.cloudinary.com/demo/messages/photo.png",
      image: { width: 1200, height: 800 },
      replyTo: { _id: parent.body.data._id, sender: { name: b.name } },
    });

    // Same shape when fetched
    const history = await request(app).get(`/api/chats/${chat._id}/messages`).set(auth(b));
    expect(history.body.data.messages[0].image).toEqual({ width: 1200, height: 800 });
  });
});
