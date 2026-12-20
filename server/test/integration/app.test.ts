import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser } from "../helpers/auth.ts";
import { User } from "../../models/user.model.ts";

useTestDb();

describe("GET /health", () => {
  it("reports OK and that optional features are off without keys", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("OK");
    expect(res.body.features).toEqual({ googleAuth: false, uploads: false });
  });
});

describe("optional features switch off cleanly", () => {
  it("Google OAuth returns 503 when not configured", async () => {
    const res = await request(app).get("/api/auth/google");
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
  });

  it("avatar upload returns 503 when Cloudinary is not configured", async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post("/api/users/me/avatar")
      .set("Authorization", `Bearer ${user.accessToken}`)
      .attach("avatar", Buffer.from("not really an image"), "a.png");
    expect(res.status).toBe(503);
  });
});

describe("auth flow", () => {
  it("signs up, logs in and reads the profile", async () => {
    const user = await createTestUser({ email: "flow@example.com" });

    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: "flow@example.com", password: user.password });
    expect(login.status).toBe(200);
    expect(login.body.data.accessToken).toEqual(expect.any(String));

    const me = await request(app)
      .get("/api/users/me")
      .set("Authorization", `Bearer ${login.body.data.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe("flow@example.com");
  });

  it("doesn't create a second account for a taken email, or say so (S25)", async () => {
    await createTestUser({ email: "dup@example.com" });
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ name: "Dup", email: "dup@example.com", password: "password123" });
    expect(res.status).toBe(202);
    expect(await User.countDocuments({ email: "dup@example.com" })).toBe(1);
  });

  it("validates the signup body", async () => {
    const res = await request(app).post("/api/auth/signup").send({ email: "nope" });
    expect(res.status).toBe(422);
  });

  it("guards protected routes", async () => {
    const res = await request(app).get("/api/users/me");
    expect(res.status).toBe(401);
  });
});
