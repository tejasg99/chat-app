import { describe, it, expect } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { User } from "../../models/user.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat } from "../helpers/chat.ts";

useTestDb();

const makeAdmin = (user: TestUser) => User.updateOne({ _id: user._id }, { role: "admin" });

const report = (by: TestUser, body: Record<string, unknown>) =>
  request(app).post("/api/reports").set(authHeader(by)).send(body);

async function reportedMessage() {
  const [admin, a, b] = await Promise.all([createTestUser(), createTestUser(), createTestUser()]);
  await makeAdmin(admin);
  const chat = await createDirectChat(a, b);
  const msg = await request(app)
    .post(`/api/chats/${chat._id}/messages`)
    .set(authHeader(b))
    .send({ content: "buy my watches" })
    .expect(201);
  const created = await report(a, {
    targetType: "message",
    targetId: msg.body.data._id,
    reason: "spam",
    description: "Third time today",
  }).expect(201);
  return {
    admin,
    a,
    b,
    messageId: msg.body.data._id as string,
    reportId: created.body.data._id as string,
  };
}

describe("submitting a report", () => {
  it("refuses reporting yourself", async () => {
    const a = await createTestUser();
    await report(a, { targetType: "user", targetId: a._id, reason: "spam" }).expect(400);
  });

  it("returns 404 for a target that doesn't exist or isn't an id", async () => {
    const a = await createTestUser();
    const missing = "0123456789abcdef01234567";
    await report(a, { targetType: "user", targetId: missing, reason: "spam" }).expect(404);
    await report(a, { targetType: "message", targetId: missing, reason: "spam" }).expect(404);
    await report(a, { targetType: "message", targetId: "not-an-id", reason: "spam" }).expect(404);
  });

  it("refuses a second report of the same thing by the same person", async () => {
    const { a, messageId } = await reportedMessage();
    await report(a, { targetType: "message", targetId: messageId, reason: "other" }).expect(409);
  });

  it("rejects an unknown reason or target type", async () => {
    const [a, b] = await Promise.all([createTestUser(), createTestUser()]);
    await report(a, { targetType: "user", targetId: b._id, reason: "rude" }).expect(422);
    await report(a, { targetType: "chat", targetId: b._id, reason: "spam" }).expect(422);
  });

  it("lists your own reports, and only yours", async () => {
    const { a, b, messageId } = await reportedMessage();
    const mine = await request(app).get("/api/reports/mine").set(authHeader(a)).expect(200);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({
      targetType: "message",
      reason: "spam",
      status: "pending",
    });
    expect(String(mine.body.data[0].targetId)).toBe(messageId);

    const theirs = await request(app).get("/api/reports/mine").set(authHeader(b)).expect(200);
    expect(theirs.body.data).toHaveLength(0);
  });
});

describe("moderating reports", () => {
  it("filters the queue by status", async () => {
    const { admin, reportId } = await reportedMessage();

    const open = await request(app)
      .get("/api/reports?status=pending")
      .set(authHeader(admin))
      .expect(200);
    expect(open.body.data.reports.map((r: { _id: string }) => r._id)).toEqual([reportId]);

    const resolved = await request(app)
      .get("/api/reports?status=resolved")
      .set(authHeader(admin))
      .expect(200);
    expect(resolved.body.data.reports).toHaveLength(0);
  });

  it("moves a report through review to resolved, and a closed report stays closed", async () => {
    const { admin, reportId } = await reportedMessage();
    const patch = (status: string) =>
      request(app).patch(`/api/reports/${reportId}`).set(authHeader(admin)).send({ status });

    expect((await patch("reviewed").expect(200)).body.data.status).toBe("reviewed");
    expect((await patch("resolved").expect(200)).body.data.status).toBe("resolved");
    await patch("dismissed").expect(400);

    const resolved = await request(app)
      .get("/api/reports?status=resolved")
      .set(authHeader(admin))
      .expect(200);
    expect(resolved.body.data.reports.map((r: { _id: string }) => r._id)).toEqual([reportId]);
  });

  it("rejects an unknown status, a missing report and a non-admin", async () => {
    const { admin, a, reportId } = await reportedMessage();
    await request(app)
      .patch(`/api/reports/${reportId}`)
      .set(authHeader(admin))
      .send({ status: "pending" })
      .expect(422);
    await request(app)
      .patch("/api/reports/0123456789abcdef01234567")
      .set(authHeader(admin))
      .send({ status: "resolved" })
      .expect(404);
    await request(app)
      .patch("/api/reports/not-an-id")
      .set(authHeader(admin))
      .send({ status: "resolved" })
      .expect(404);
    await request(app)
      .patch(`/api/reports/${reportId}`)
      .set(authHeader(a))
      .send({ status: "resolved" })
      .expect(403);
  });
});
