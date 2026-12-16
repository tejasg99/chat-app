import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { authHeader, createGroupChat } from "../helpers/chat.ts";
import { Chat } from "../../models/chat.model.ts";
import { User } from "../../models/user.model.ts";
import { cleanAvatars } from "../../services/avatarCleanup.service.ts";

// The real upload service on a fake Cloudinary, to see exactly what gets deleted.
vi.mock("../../config/env.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/env.ts")>();
  return {
    env: { ...actual.env, cloudinaryCloudName: "demo" },
    features: { ...actual.features, uploads: true },
  };
});
const { destroy } = vi.hoisted(() => ({ destroy: vi.fn(async (_publicId: string) => {}) }));
vi.mock("cloudinary", () => {
  let uploads = 0;
  return {
    v2: {
      config: vi.fn(),
      uploader: {
        destroy,
        upload_stream: (
          { folder }: { folder: string },
          done: (error: null, result: Record<string, unknown>) => void,
        ) => ({
          end: () => {
            const id = `${folder}/up${++uploads}`;
            done(null, { secure_url: urlOf(id), public_id: id, width: 1, height: 1 });
          },
        }),
      },
    },
  };
});

useTestDb();
beforeEach(() => destroy.mockClear());

const urlOf = (publicId: string) =>
  `https://res.cloudinary.com/demo/image/upload/v1/${publicId}.png`;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("rest of the image"),
]);

const upload = async (user: TestUser): Promise<string> => {
  const res = await request(app)
    .post("/api/users/me/avatar")
    .set(authHeader(user))
    .attach("avatar", png, { filename: "a.png", contentType: "image/png" });
  expect(res.status).toBe(200);
  return res.body.data.avatar;
};
const patchMe = (user: TestUser, body: object) =>
  request(app).patch("/api/users/me").set(authHeader(user)).send(body);
const avatarOf = async (id: string) => (await User.findById(id).lean())!.avatar;

describe("avatars change only through the upload routes (S12, S13)", () => {
  it("can't be used to delete someone else's photo", async () => {
    const [victim, attacker] = await Promise.all([createTestUser(), createTestUser()]);
    const photo = await upload(victim);

    // The original attack: point at the victim's photo, then replace "your old photo"
    await patchMe(attacker, { avatar: photo });
    await patchMe(attacker, { avatar: "https://example.com/other.png" });
    await upload(attacker);

    expect(destroy).not.toHaveBeenCalled();
    expect(await avatarOf(victim._id)).toBe(photo);
  });

  it("deletes nothing even if a copied URL is already stored", async () => {
    const [victim, attacker] = await Promise.all([createTestUser(), createTestUser()]);
    const photo = await upload(victim);
    await User.updateOne({ _id: attacker._id }, { avatar: photo });

    await upload(attacker);
    await request(app)
      .delete("/api/users/me")
      .set(authHeader(attacker))
      .send({ password: attacker.password })
      .expect(200);

    // Only the attacker's own upload went, when their account did
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(urlOf(destroy.mock.calls[0][0])).not.toBe(photo);
  });

  it("ignores an avatar URL on the profile, and still saves the name", async () => {
    const user = await createTestUser();
    const res = await patchMe(user, { name: "New Name", avatar: "http://tracker.example/p.gif" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: "New Name", avatar: "" });
    expect(await avatarOf(user._id)).toBe("");
  });

  it("ignores an avatar URL when a group is created", async () => {
    const [a, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const res = await request(app)
      .post("/api/chats/group")
      .set(authHeader(a))
      .send({ name: "Team", members: [b._id, c._id], avatar: "http://tracker.example/p.gif" });
    expect(res.status).toBe(201);
    expect(res.body.data.avatar).toBe("");
  });

  it("deletes your own previous photo, and a group's, when replaced", async () => {
    const [a, b, c] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
    const first = await upload(a);
    await upload(a);
    expect(destroy.mock.calls.map(([id]) => urlOf(id))).toEqual([first]);

    destroy.mockClear();
    const group = await createGroupChat(a, [b, c]);
    const setPhoto = () =>
      request(app)
        .patch(`/api/chats/${group._id}/avatar`)
        .set(authHeader(a))
        .attach("image", png, { filename: "g.png", contentType: "image/png" });
    const one = await setPhoto();
    expect(one.status).toBe(200);
    expect(one.body.data.avatar).toContain("chat-app/group-avatars/");
    expect(one.body.data.chat.members).toHaveLength(3);
    expect(destroy).not.toHaveBeenCalled();
    await setPhoto();
    expect(destroy.mock.calls.map(([id]) => urlOf(id))).toEqual([one.body.data.avatar]);
  });

  it("doesn't expose the stored id", async () => {
    const user = await createTestUser();
    await upload(user);
    const me = await request(app).get("/api/users/me").set(authHeader(user));
    expect(me.body.data).not.toHaveProperty("avatarPublicId");
    expect(me.body.data).not.toHaveProperty("emailVerified");
  });
});

describe("cleaning up avatars from before the fix", () => {
  const setup = async () => {
    const [tracker, google, ours, copied, copier] = await Promise.all(
      Array.from({ length: 5 }, () => createTestUser()),
    );
    const group = await createGroupChat(tracker, [google, ours]);
    const avatars: [TestUser, string][] = [
      [tracker, "http://tracker.example/p.gif"],
      [google, "https://lh3.googleusercontent.com/a/photo=s96-c"],
      [ours, urlOf("chat-app/avatars/ours")],
      [copied, urlOf("chat-app/avatars/shared")],
      [copier, urlOf("chat-app/avatars/shared")],
    ];
    for (const [u, avatar] of avatars) await User.updateOne({ _id: u._id }, { avatar });
    await Chat.updateOne(
      { _id: group._id },
      { avatar: "https://res.cloudinary.com/someone-else/image/upload/x.png" },
    );
    return { tracker, google, ours, copied, copier, group };
  };

  it("a dry run reports and changes nothing", async () => {
    const { tracker, ours, copied, copier, group } = await setup();
    const report = await cleanAvatars("demo", false);
    expect(report.foreign.map((h) => h.id).sort()).toEqual([tracker._id, group._id].sort());
    expect(report.missingId).toMatchObject([{ id: ours._id, publicId: "chat-app/avatars/ours" }]);
    expect(report.shared.map((h) => h.id).sort()).toEqual([copied._id, copier._id].sort());
    expect(await avatarOf(tracker._id)).toBe("http://tracker.example/p.gif");
    expect((await User.findById(ours._id).lean())!.avatarPublicId).toBeUndefined();
  });

  it("apply clears foreign avatars, stores ids for ours, and leaves shared ones alone", async () => {
    const { tracker, google, ours, copier, group } = await setup();
    await cleanAvatars("demo", true);

    expect(await avatarOf(tracker._id)).toBe("");
    expect((await Chat.findById(group._id).lean())!.avatar).toBe("");
    expect(await avatarOf(google._id)).toContain("googleusercontent.com");
    expect((await User.findById(ours._id).lean())!.avatarPublicId).toBe("chat-app/avatars/ours");
    const left = await User.findById(copier._id).lean();
    expect(left!.avatar).toBe(urlOf("chat-app/avatars/shared"));
    expect(left!.avatarPublicId).toBeUndefined();

    // Nothing left to do the second time
    const again = await cleanAvatars("demo", true);
    expect(again.foreign).toEqual([]);
    expect(again.missingId).toEqual([]);
  });

  it.each([
    "https://res.cloudinary.com.evil.example/demo/image/upload/x.png",
    "http://res.cloudinary.com/demo/image/upload/x.png",
    "https://evilgoogleusercontent.com/a.png",
    "https://lh3.googleusercontent.com.evil.example/a.png",
    "javascript:alert(1)",
    "not a url",
  ])("counts %s as foreign", async (avatar) => {
    const user = await createTestUser();
    await User.updateOne({ _id: user._id }, { avatar });
    expect((await cleanAvatars("demo", false)).foreign).toHaveLength(1);
  });
});
