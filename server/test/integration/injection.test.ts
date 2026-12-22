import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../app.ts";
import { useTestDb } from "../helpers/db.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import { createTestUser, makeAdmin, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat, createGroupChat } from "../helpers/chat.ts";

/*
 * Mongoose's sanitizeFilter is off because it breaks the app's own queries (see
 * config/db.ts), so validation is what keeps query operators out (S24). Every
 * route that takes input gets an operator object in each field: it must be
 * refused with a 4xx, never reach a query and never cause a 500.
 *
 * Add a row when you add a route.
 */

useTestDb();
const { connect, waitFor } = useSocketServer();

const OPERATORS = [{ $ne: null }, { $gt: "" }, { $regex: ".*" }];

let me: TestUser;
let other: TestUser;
let paths: Record<string, string>;

beforeEach(async () => {
  const third = await createTestUser();
  [me, other] = await Promise.all([createTestUser(), createTestUser()]);
  await makeAdmin(me);
  const direct = await createDirectChat(me, other);
  const group = await createGroupChat(me, [other, third]);
  const message = await request(app)
    .post(`/api/chats/${direct._id}/messages`)
    .set(authHeader(me))
    .send({ content: "hello" });
  const report = await request(app)
    .post("/api/reports")
    .set(authHeader(me))
    .send({ targetType: "user", targetId: third._id, reason: "spam" });
  expect([message.status, report.status]).toEqual([201, 201]);
  paths = {
    ":direct": direct._id,
    ":group": group._id,
    ":message": message.body.data._id,
    ":report": report.body.data._id,
    ":third": third._id,
  };
});

const fill = (path: string) => path.replace(/:\w+/g, (key) => paths[key]);

type Method = "post" | "patch" | "delete";
// [method, path, valid fields, the field under attack, expected status]
const BODIES: [Method, string, Record<string, unknown>, string, number][] = [
  ["post", "/auth/signup", { name: "Ann", password: "password123" }, "email", 422],
  ["post", "/auth/signup", { name: "Ann", email: "a@example.com" }, "password", 422],
  ["post", "/auth/signup", { email: "a@example.com", password: "password123" }, "name", 422],
  ["post", "/auth/login", { password: "password123" }, "email", 422],
  ["post", "/auth/login", { email: "a@example.com" }, "password", 422],
  ["post", "/auth/refresh-token", {}, "refreshToken", 401],
  ["post", "/auth/google/exchange", {}, "code", 422],
  ["post", "/auth/change-password", { newPassword: "password456" }, "currentPassword", 422],
  ["post", "/auth/change-password", { currentPassword: "password123" }, "newPassword", 422],
  ["patch", "/users/me", {}, "name", 422],
  ["delete", "/users/me", {}, "password", 422],
  ["patch", "/users/me/privacy", {}, "lastSeen", 422],
  ["patch", "/users/me/privacy", {}, "readReceipts", 422],
  ["patch", "/users/me/privacy", {}, "typing", 422],
  ["patch", "/users/me/privacy", {}, "messages", 422],
  ["patch", "/users/me/privacy", {}, "groups", 422],
  ["patch", "/users/me/privacy", {}, "findableByEmail", 422],
  ["post", "/chats/direct", {}, "targetUserId", 422],
  ["post", "/chats/group", { name: "Team" }, "members", 422],
  ["post", "/chats/group", { members: ["a", "b"] }, "name", 422],
  ["patch", "/chats/:group", {}, "name", 422],
  ["patch", "/chats/:group", {}, "hideHistory", 422],
  ["post", "/chats/:group/members", {}, "members", 422],
  ["post", "/chats/:direct/messages", {}, "content", 422],
  ["post", "/chats/:direct/messages", { content: "hi" }, "replyTo", 422],
  ["post", "/chats/:direct/messages", { content: "hi" }, "clientId", 422],
  ["post", "/chats/:direct/messages", { content: "hi" }, "type", 422],
  ["patch", "/messages/:message", {}, "content", 422],
  ["post", "/messages/:message/reactions", {}, "emoji", 422],
  ["post", "/reports", { targetType: "user", reason: "spam" }, "targetId", 422],
  ["post", "/reports", { targetId: "x", reason: "spam" }, "targetType", 422],
  ["post", "/reports", { targetId: "x", targetType: "user" }, "reason", 422],
  ["patch", "/reports/:report", {}, "status", 422],
  ["patch", "/reports/:report", { status: "reviewed" }, "note", 422],
  ["post", "/auth/google/exchange", { code: "x".repeat(43) }, "codeVerifier", 422],
  ["post", "/auth/2fa/verify", { code: "123456" }, "challengeToken", 422],
  ["post", "/auth/2fa/verify", { challengeToken: "t".repeat(43) }, "code", 422],
  ["post", "/auth/2fa/verify", { challengeToken: "t".repeat(43) }, "recoveryCode", 422],
  ["post", "/auth/2fa/enable", {}, "code", 422],
  ["post", "/auth/reauth", {}, "password", 422],
  ["post", "/admin/users/:third/ban", {}, "reason", 422],
  ["post", "/admin/reports/:report/reporter", {}, "reason", 422],
];

/** Auth routes that work without a session */
const SIGNED_OUT = new Set([
  "/auth/signup",
  "/auth/login",
  "/auth/refresh-token",
  "/auth/google/exchange",
  "/auth/2fa/verify",
]);

describe("query operators in request bodies (S24)", () => {
  it.each(BODIES)("%s %s with %j refuses an object in `%s`", async (...row) => {
    const [method, path, body, field, status] = row;
    const signedOut = SIGNED_OUT.has(path);
    for (const operator of OPERATORS) {
      const req = request(app)[method](`/api${fill(path)}`);
      if (!signedOut) req.set(authHeader(me));
      const res = await req.send({ ...body, [field]: operator });
      expect(res.status, JSON.stringify(res.body)).toBe(status);
    }
  });

  it("refuses them inside arrays of ids", async () => {
    const send = (path: string, body: object) =>
      request(app)
        .post(`/api${fill(path)}`)
        .set(authHeader(me))
        .send(body);
    await send("/chats/:group/members", { members: [{ $ne: null }] }).expect(422);
    await send("/chats/group", { name: "T2", members: [{ $ne: null }, other._id] }).expect(422);
  });

  it("refuses them in form-encoded sign-ins", async () => {
    await request(app)
      .post("/api/auth/login")
      .type("form")
      .send("email[$ne]=x&password[$ne]=x")
      .expect(422);
  });
});

describe("query operators in query strings (S24)", () => {
  // 200: `x[$ne]` is just an unknown parameter name, because Express doesn't nest it
  it.each([
    ["/users/search?q[$ne]=x", 422],
    ["/users/search?q=ab&limit[$gt]=1", 200],
    ["/chats/:direct/messages?cursor[$ne]=x", 200],
    ["/chats/:direct/messages?cursor=a&cursor=b", 422],
    ["/chats?before[$ne]=x", 200],
    ["/reports?status[$ne]=x", 200],
    // Photo links are read before anyone is signed in
    ["/photos/:message?v[$ne]=x&e[$gt]=0&s[$ne]=x", 404],
    ["/photos/:message?v=a&v=b&e=9999999999&s=x", 404],
  ])("GET %s answers %i", async (path, status) => {
    const res = await request(app)
      .get(`/api${fill(path)}`)
      .set(authHeader(me));
    expect(res.status, JSON.stringify(res.body)).toBe(status);
  });
});

describe("query operators over the socket (S24)", () => {
  it.each([
    ["message:delete", { messageId: { $ne: null } }],
    ["message:react", { messageId: { $ne: null }, emoji: "👍" }],
    ["message:react", { messageId: "0123456789abcdef01234567", emoji: { $ne: null } }],
    ["message:edit", { messageId: { $ne: null }, content: "x" }],
    ["message:send", { chatId: { $ne: null }, content: "x" }],
  ])("%s refuses %j", async (event, payload) => {
    const socket = await connect(me);
    const error = waitFor<{ message: string }>(socket, "error");
    socket.emit(event, payload);
    await expect(error).resolves.toMatchObject({ message: expect.any(String) });
  });
});
