import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { createDirectChat, createGroupChat } from "../helpers/chat.ts";
import { makeGif, makePng } from "../helpers/images.ts";
import { User } from "../../models/user.model.ts";

// Pretend Cloudinary is configured and stub the upload itself.
vi.mock("../../config/env.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/env.ts")>();
  return { ...actual, features: { ...actual.features, uploads: true } };
});
const { discardImage } = vi.hoisted(() => ({
  discardImage: vi.fn(async (_publicId?: string | null) => {}),
}));
vi.mock("../../services/upload.service.ts", () => ({
  discardImage,
  uploadAvatarService: vi.fn(async () => ({
    url: "https://res.cloudinary.com/demo/avatars/new.png",
    publicId: "avatars/new",
    width: 400,
    height: 400,
  })),
  uploadImageService: vi.fn(async () => ({
    url: "https://res.cloudinary.com/demo/group.png",
    publicId: "group-avatars/photo",
  })),
  uploadPhotoService: vi.fn(async () => ({
    publicId: "messages/photo",
    width: 1200,
    height: 800,
  })),
  discardPhoto: vi.fn(async () => {}),
}));

useTestDb();

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.accessToken}` });
// Real signatures: the upload middleware checks the bytes, not the declared type
const png = makePng();
const gif = makeGif();
const notAnImage = Buffer.from("<script>alert(1)</script>");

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
      content: expect.stringMatching(/^\/api\/photos\//),
      image: { width: 1200, height: 800 },
      replyTo: { _id: parent.body.data._id, sender: { name: b.name } },
    });

    // Same shape when fetched
    const history = await request(app).get(`/api/chats/${chat._id}/messages`).set(auth(b));
    expect(history.body.data.messages[0].image).toEqual({ width: 1200, height: 800 });
  });
});

describe("upload content checks (M5)", () => {
  it("rejects a file whose bytes aren't an image, whatever its MIME type says", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/users/me/avatar")
      .set(auth(user))
      .attach("avatar", notAnImage, { filename: "a.png", contentType: "image/png" });
    expect(res.status).toBe(415);
  });

  it("rejects GIF avatars by content even when labelled PNG", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/users/me/avatar")
      .set(auth(user))
      .attach("avatar", gif, { filename: "a.png", contentType: "image/png" });
    expect(res.status).toBe(415);
  });

  it("rejects a declared MIME type that isn't allowed", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/users/me/avatar")
      .set(auth(user))
      .attach("avatar", png, { filename: "a.svg", contentType: "image/svg+xml" });
    expect(res.status).toBe(415);
  });

  it("returns 413 for files over 5 MB", async () => {
    const user = await createTestUser();
    const big = Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024 + 1)]);
    const res = await request(app)
      .post("/api/users/me/avatar")
      .set(auth(user))
      .attach("avatar", big, { filename: "a.png", contentType: "image/png" });
    expect(res.status).toBe(413);
  });

  it("deletes the previous avatar from Cloudinary, by its stored id, when it is replaced", async () => {
    const user = await createTestUser();
    await User.updateOne(
      { _id: user._id },
      {
        avatar: "https://res.cloudinary.com/demo/image/upload/v1/chat-app/avatars/old.png",
        avatarPublicId: "chat-app/avatars/old",
      },
    );
    discardImage.mockClear();

    const res = await request(app)
      .post("/api/users/me/avatar")
      .set(auth(user))
      .attach("avatar", png, { filename: "a.png", contentType: "image/png" });
    expect(res.status).toBe(200);
    expect(discardImage.mock.calls).toEqual([["chat-app/avatars/old"]]);
    const saved = await User.findById(user._id).lean();
    expect(saved!.avatarPublicId).toBe("avatars/new");
  });

  it("checks group admin rights before uploading a group photo", async () => {
    const [admin, m1, m2] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const group = await request(app)
      .post("/api/chats/group")
      .set(auth(admin))
      .send({ name: "Photos", members: [m1._id, m2._id] });
    const { uploadImageService } = await import("../../services/upload.service.ts");
    vi.mocked(uploadImageService).mockClear();

    const res = await request(app)
      .patch(`/api/chats/${group.body.data._id}/avatar`)
      .set(auth(m1))
      .attach("image", png, { filename: "g.png", contentType: "image/png" });
    expect(res.status).toBe(403);
    expect(uploadImageService).not.toHaveBeenCalled();
  });
});

describe("who may upload is checked before the file is read (S19)", () => {
  const sendPhoto = (from: TestUser, chatId: string, file = png) =>
    request(app)
      .post(`/api/chats/${chatId}/messages/image`)
      .set(auth(from))
      .attach("image", file, { filename: "p.png", contentType: "image/png" });

  // Would be refused with 413 if anything read it
  const tooBig = Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024 + 1)]);

  it("refuses someone outside the chat without uploading or reading the file", async () => {
    const [a, b, stranger] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const chat = await createDirectChat(a, b);
    const { uploadPhotoService } = await import("../../services/upload.service.ts");
    vi.mocked(uploadPhotoService).mockClear();

    expect((await sendPhoto(stranger, chat._id)).status).toBe(403);
    expect((await sendPhoto(stranger, chat._id, notAnImage)).status).toBe(403);
    expect((await sendPhoto(stranger, chat._id, tooBig)).status).toBe(403);
    expect((await sendPhoto(stranger, "not-an-id")).status).toBe(404);
    expect(uploadPhotoService).not.toHaveBeenCalled();
  });

  it("refuses both sides of a blocked chat without uploading", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    await request(app).post(`/api/users/block/${b._id}`).set(auth(a)).expect(200);
    const { uploadPhotoService } = await import("../../services/upload.service.ts");
    vi.mocked(uploadPhotoService).mockClear();

    expect((await sendPhoto(a, chat._id)).status).toBe(403);
    expect((await sendPhoto(b, chat._id)).status).toBe(403);
    expect(uploadPhotoService).not.toHaveBeenCalled();
  });

  it("refuses a group photo from a non-admin before reading the file", async () => {
    const [admin, m1, m2] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const group = await createGroupChat(admin, [m1, m2]);
    const res = await request(app)
      .patch(`/api/chats/${group._id}/avatar`)
      .set(auth(m1))
      .attach("image", notAnImage, { filename: "g.png", contentType: "image/png" });
    expect(res.status).toBe(403);
  });
});
