import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser } from "../helpers/auth.ts";
import { createDirectChat } from "../helpers/chat.ts";
import { makePng } from "../helpers/images.ts";
import { readImageSize } from "../../services/memoryUpload.service.ts";

// config/env.ts reads this once at import, so set it before the app loads
vi.hoisted(() => {
  process.env.UPLOAD_DRIVER = "memory";
});
const { default: app } = await import("../../app.ts");

useTestDb();

const png = makePng(3, 2);

describe("UPLOAD_DRIVER=memory", () => {
  it("reads PNG and GIF sizes, and nothing for other formats", () => {
    expect(readImageSize(png)).toEqual({ width: 3, height: 2 });
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([5, 0, 4, 0])]);
    expect(readImageSize(gif)).toEqual({ width: 5, height: 4 });
    expect(readImageSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBeNull();
  });

  it("stores an image message and serves its bytes back", async () => {
    const [alice, bob] = await Promise.all([createTestUser(), createTestUser()]);
    const chat = await createDirectChat(alice, bob);

    const res = await request(app)
      .post(`/api/chats/${chat._id}/messages/image`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .attach("image", png, { filename: "a.png", contentType: "image/png" });

    expect(res.status).toBe(201);
    const url: string = res.body.data.content;
    expect(url).toMatch(new RegExp(`^/api/photos/${res.body.data._id}\\?`));
    expect(res.body.data).toMatchObject({ type: "image" });

    const image = await request(app).get(url);
    expect(image.status).toBe(200);
    expect(image.headers["content-type"]).toBe("image/png");
    expect(Buffer.compare(image.body as Buffer, png)).toBe(0);
  });

  it("returns 404 for an id it doesn't hold", async () => {
    const res = await request(app).get("/api/uploads/memory/not-a-real-id");
    expect(res.status).toBe(404);
  });
});
