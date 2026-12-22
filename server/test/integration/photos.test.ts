import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { v2 as cloudinary } from "cloudinary";
import { Types } from "mongoose";
import { Message } from "../../models/message.model.ts";
import { User } from "../../models/user.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, makeAdmin, type TestUser } from "../helpers/auth.ts";
import {
  allowGroupAdds,
  authHeader,
  createDirectChat,
  createGroupChat,
  listMessages,
  requestDirectChat,
} from "../helpers/chat.ts";
import { makePng, pngChunk } from "../helpers/images.ts";
import { sleep } from "../helpers/sockets.ts";
import type { ChatDTO, MessageDTO } from "../../types/index.ts";

// Milestone 13 (S18): photos are private, and a link works for one person, for a while.

// config/env.ts reads these once at import, so set them before the app loads
vi.hoisted(() => {
  process.env.UPLOAD_DRIVER = "memory";
  process.env.CLOUDINARY_CLOUD_NAME = "ourcloud";
});
const { default: app } = await import("../../app.ts");
const { migratePhotos } = await import("../../services/photoMigration.service.ts");
const { photoUrl, readPhotoUrl } = await import("../../utils/photoUrl.ts");

useTestDb();
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const png = makePng();
const sendPhoto = async (from: TestUser, chatId: string, file = png): Promise<MessageDTO> => {
  const res = await request(app)
    .post(`/api/chats/${chatId}/messages/image`)
    .set(authHeader(from))
    .attach("image", file, { filename: "p.png", contentType: "image/png" });
  expect(res.status).toBe(201);
  return res.body.data;
};
const linkFor = async (viewer: TestUser, chatId: string): Promise<string> =>
  (await listMessages(viewer, chatId)).find((m) => m.type === "image")!.content;
const statusOf = async (url: string) => (await request(app).get(url)).status;
const newLink = (viewer: TestUser, messageId: string) =>
  request(app).get(`/api/messages/${messageId}/photo`).set(authHeader(viewer));

const chatWithPhoto = async () => {
  const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
  const chat = await createDirectChat(a, b);
  const photo = await sendPhoto(a, chat._id);
  return { a, b, chat, photo, link: await linkFor(b, chat._id) };
};

describe("a photo link", () => {
  it("shows the photo without its metadata, and lets the browser keep a copy it has to check", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(a, b);
    await sendPhoto(a, chat._id, makePng(3, 2, [pngChunk("eXIf", Buffer.from("GPS 51.5N"))]));
    const link = await linkFor(b, chat._id);

    const res = await request(app).get(link).expect(200);
    expect(Buffer.compare(res.body as Buffer, png)).toBe(0);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toBe("private, no-cache");
    await request(app).get(link).set("If-None-Match", res.headers.etag).expect(304);
  });

  it("differs per reader, and says nothing about where the photo is kept", async () => {
    const { a, b, chat, photo, link } = await chatWithPhoto();
    expect(photo.content).not.toBe(link);
    expect(photo.content).toContain(a._id);
    expect(link).toContain(b._id);
    const everything = JSON.stringify([
      photo,
      await listMessages(b, chat._id),
      (await request(app).get("/api/chats").set(authHeader(b))).body,
    ]);
    expect(everything).not.toMatch(/memory|cloudinary|publicId/);
    const stored = await Message.findById(photo._id).lean();
    const id = stored!.image!.publicId!.replace("memory/", "");
    expect(await statusOf(`/api/uploads/memory/${id}`)).toBe(404);
  });

  it("stops working when it runs out, and there's a new one for the asking", async () => {
    const { b, photo, link } = await chatWithPhoto();
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: now + 14 * 60_000 });
    expect(await statusOf(link)).toBe(200);
    vi.setSystemTime(now + 31 * 60_000);
    expect(await statusOf(link)).toBe(404);
    vi.useRealTimers();
    const res = await newLink(b, photo._id).expect(200);
    expect(await statusOf(res.body.data.url)).toBe(200);
  });

  it("can't be changed to suit someone else", async () => {
    const { a, photo, link } = await chatWithPhoto();
    const stranger = await createTestUser();
    const url = new URL(link, "http://x");
    const alter = (change: (q: URLSearchParams) => void, id = photo._id) => {
      const q = new URLSearchParams(url.search);
      change(q);
      return `/api/photos/${id}?${q}`;
    };
    for (const bad of [
      alter((q) => q.set("v", a._id)),
      alter((q) => q.set("v", stranger._id)),
      alter((q) => q.set("e", String(Number(q.get("e")) + 900))),
      alter((q) => q.set("r", "1")),
      alter((q) => q.delete("s")),
      alter((q) => q.set("s", "")),
      alter((q) => q.append("v", stranger._id)),
      alter(() => {}, new Types.ObjectId().toString()),
      `/api/photos/${photo._id}`,
      `/api/photos/not-an-id?${url.searchParams}`,
    ]) {
      expect(await statusOf(bad), bad).toBe(404);
    }
    await newLink(stranger, photo._id).expect(404);
  });

  it("stops working when the message is deleted, for a browser's copy too", async () => {
    const { a, b, photo, link } = await chatWithPhoto();
    const { etag } = (await request(app).get(link).expect(200)).headers;
    await request(app).delete(`/api/messages/${photo._id}`).set(authHeader(a)).expect(200);
    await request(app).get(link).set("If-None-Match", etag).expect(404);
    await newLink(b, photo._id).expect(404);
  });

  it("stops working when its reader leaves, is removed or is banned", async () => {
    const [owner, m1, m2] = await Promise.all([
      createTestUser(),
      createTestUser(),
      createTestUser(),
    ]);
    const group = await createGroupChat(owner, [m1, m2]);
    const photo = await sendPhoto(owner, group._id);
    const [l1, l2] = [await linkFor(m1, group._id), await linkFor(m2, group._id)];
    await request(app)
      .delete(`/api/chats/${group._id}/members/${m1._id}`)
      .set(authHeader(owner))
      .expect(200);
    expect(await statusOf(l1)).toBe(404);
    await newLink(m1, photo._id).expect(404);
    expect(await statusOf(l2)).toBe(200);
    await User.updateOne({ _id: m2._id }, { isBlocked: true });
    expect(await statusOf(l2)).toBe(404);
  });

  it("isn't for someone who joined after it was sent", async () => {
    const [owner, m1, m2, late] = await Promise.all(
      Array.from({ length: 4 }, () => createTestUser()),
    );
    const group = await createGroupChat(owner, [m1, m2]);
    const photo = await sendPhoto(owner, group._id);
    await sleep(5);
    await allowGroupAdds(late);
    await request(app)
      .post(`/api/chats/${group._id}/members`)
      .set(authHeader(owner))
      .send({ members: [late._id] })
      .expect(200);
    await newLink(late, photo._id).expect(404);
    const forged = photoUrl({ messageId: photo._id, viewerId: late._id, scope: "member" });
    expect(await statusOf(forged)).toBe(404);
  });

  it("isn't there in a request until it's accepted", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await requestDirectChat(a, b);
    const photo = await sendPhoto(a, chat._id);
    expect(await statusOf(photo.content)).toBe(200);

    const list = await request(app).get("/api/chats").set(authHeader(b)).expect(200);
    expect((list.body.data as ChatDTO[])[0].lastMessage).toMatchObject({
      type: "image",
      content: "",
    });
    expect(await linkFor(b, chat._id)).toBe("");
    await newLink(b, photo._id).expect(404);

    await request(app).post(`/api/chats/${chat._id}/accept`).set(authHeader(b)).expect(200);
    expect(await statusOf(await linkFor(b, chat._id))).toBe(200);
  });

  it("is given to admins only for a reported message", async () => {
    const { b, photo } = await chatWithPhoto();
    const admin = await createTestUser();
    await makeAdmin(admin);
    const link = photoUrl({ messageId: photo._id, viewerId: admin._id, scope: "report" });
    expect(await statusOf(link)).toBe(404);

    await request(app)
      .post("/api/reports")
      .set(authHeader(b))
      .send({ targetType: "message", targetId: photo._id, reason: "spam" })
      .expect(201);
    const res = await request(app).get("/api/reports").set(authHeader(admin)).expect(200);
    const url = res.body.data.reports[0].message.content;
    expect(await statusOf(url)).toBe(200);
    // Being an admin isn't enough for an ordinary link
    await newLink(admin, photo._id).expect(404);
    await User.updateOne({ _id: admin._id }, { role: "user" });
    expect(await statusOf(url)).toBe(404);
  });
});

it("keeps the same link for a while, so lists don't reload every photo", () => {
  const link = { messageId: "a".repeat(24), viewerId: "b", scope: "member" as const };
  const start = 1_800_000_000_000; // on a quarter hour
  const url = photoUrl(link, start);
  expect(photoUrl(link, start + 14 * 60_000)).toBe(url);
  expect(photoUrl(link, start + 15 * 60_000)).not.toBe(url);
  const query = Object.fromEntries(new URL(url, "http://x").searchParams);
  expect(readPhotoUrl(link.messageId, query, start + 29 * 60_000)).toEqual(link);
  expect(readPhotoUrl(link.messageId, query, start + 30 * 60_000)).toBeNull();
});

// ─── Photos at Cloudinary ─────────────────────────────────────────────────────

const OLD = "https://res.cloudinary.com/ourcloud/image/upload/v1/chat-app/messages";

describe("fetching from Cloudinary", () => {
  // The memory driver leaves the SDK unset; these keys belong to nobody
  cloudinary.config({ cloud_name: "ourcloud", api_key: "1", api_secret: "not-a-real-secret" });

  const withImage = async (update: Record<string, unknown>) => {
    const { photo, link } = await chatWithPhoto();
    await Message.updateOne({ _id: photo._id }, update);
    return link;
  };
  const answer = (body: BodyInit | null, init: ResponseInit) => {
    const fetchMock = vi.fn(
      async (_url: string | URL, _init?: RequestInit) => new Response(body, init),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };
  const jpg = { headers: { "content-type": "image/jpeg" } };

  it("asks for the private file with a signed address, and never passes that on", async () => {
    const link = await withImage({
      image: { publicId: "chat-app/messages/abc", version: 7, format: "jpg" },
    });
    const fetchMock = answer("pixels", jpg);
    const res = await request(app).get(link).expect(200);
    expect(String(res.body)).toBe("pixels");
    expect(res.headers["content-type"]).toBe("image/jpeg");
    expect(JSON.stringify(res.headers)).not.toContain("cloudinary");
    expect(String(fetchMock.mock.calls[0][0])).toMatch(
      /\/image\/authenticated\/s--[\w-]+--\/v7\/chat-app\/messages\/abc\.jpg/,
    );
  });

  it("still shows photos from before they were private", async () => {
    const link = await withImage({ content: `${OLD}/old.jpg`, $unset: { image: 1 } });
    const fetchMock = answer("pixels", jpg);
    await request(app).get(link).expect(200);
    expect(fetchMock.mock.calls[0][0]).toBe(`${OLD}/old.jpg`);
  });

  it.each([
    "http://169.254.169.254/latest/meta-data",
    "https://res.cloudinary.com/othercloud/image/upload/v1/chat-app/messages/x.jpg",
    "https://res.cloudinary.com.evil.example/ourcloud/image/upload/v1/chat-app/messages/x.jpg",
    "https://res.cloudinary.com/ourcloud/image/upload/v1/chat-app/avatars/x.jpg",
    "https://res.cloudinary.com/ourcloud/image/upload/v1/chat-app/messages/%2e%2e/x.jpg",
  ])("never fetches any other address (%s)", async (content) => {
    const link = await withImage({ content, $unset: { image: 1 } });
    const fetchMock = answer("secret", jpg);
    expect(await statusOf(link)).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["it's gone", 404, "image/jpeg", 404],
    ["Cloudinary fails", 500, "image/jpeg", 502],
    ["it isn't an image", 200, "text/html", 502],
  ])("answers sensibly when %s", async (_what, status, type, expected) => {
    const link = await withImage({ image: { publicId: "chat-app/messages/abc" } });
    answer("nope", { status, headers: { "content-type": type } });
    const res = await request(app).get(link);
    expect(res.status).toBe(expected);
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });
});

describe("migrate:photos", () => {
  const old = async (sender: Types.ObjectId, content: string, extra = {}) =>
    (
      await Message.create({ chat: new Types.ObjectId(), sender, content, type: "image", ...extra })
    )._id.toString();

  it("moves our photos, lists the odd ones, and can be run again", async () => {
    const [ann, bob] = [new Types.ObjectId(), new Types.ObjectId()];
    const one = await old(ann, `${OLD}/one.jpg`, { image: { width: 4, height: 3 } });
    const twice = [await old(ann, `${OLD}/two.png`), await old(ann, `${OLD}/two.png`)];
    const copied = [await old(ann, `${OLD}/three.png`), await old(bob, `${OLD}/three.png`)];
    const foreign = await old(bob, "https://example.com/tracker.png");
    const broken = await old(bob, `${OLD}/broken.png`);
    await old(bob, "Photo", { image: { publicId: "chat-app/messages/new" } });

    const makePrivate = vi.fn(async (id: string) => {
      if (id.endsWith("broken")) throw { message: "Server error" };
      return { version: 9, format: "webp" };
    });
    const dry = await migratePhotos("ourcloud", false, makePrivate);
    expect(makePrivate).not.toHaveBeenCalled();
    expect(dry.moved).toEqual([one, ...twice, broken]);
    expect((await Message.findById(one).lean())!.content).toBe(`${OLD}/one.jpg`);

    const report = await migratePhotos("ourcloud", true, makePrivate);
    expect(report).toEqual({
      moved: [one, ...twice],
      shared: [{ publicId: "chat-app/messages/three", messages: copied }],
      foreign: [foreign],
      failed: [{ message: broken, error: "Server error" }],
    });
    expect(makePrivate).toHaveBeenCalledTimes(3);
    expect(await Message.findById(one).lean()).toMatchObject({
      content: "Photo",
      image: { width: 4, height: 3, publicId: "chat-app/messages/one", version: 9, format: "webp" },
    });

    const again = await migratePhotos("ourcloud", true, makePrivate);
    expect(again.moved).toEqual([]);
    expect(again.failed).toHaveLength(1);
  });
});
