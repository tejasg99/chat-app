import { Writable } from "node:stream";
import mongoose from "mongoose";
import pino from "pino";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Message } from "../../models/message.model.ts";
import {
  CryptoBackupKey,
  CryptoDevice,
  CryptoEvent,
  CryptoIdentity,
  CryptoOneTimeKey,
} from "../../models/crypto.model.ts";
import { Session } from "../../models/session.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, loginAgain, makeAdmin, type TestUser } from "../helpers/auth.ts";
import { authHeader, createDirectChat, createGroupChat, listMessages } from "../helpers/chat.ts";
import {
  newClientId,
  sealed,
  sendEncrypted,
  setUpEncryption,
  textOf,
  unlockEncryption,
  type CryptoUser,
} from "../helpers/e2ee.ts";
import { makePng } from "../helpers/images.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import type { ChatDTO, MessageDTO } from "../../types/index.ts";

// Milestone 15: encrypted direct chats, with the web app's real encryption code against
// this API. What the engine does on its own is tested in client/lib/e2ee/engine.test.ts.

// Everything the server logs, at the most talkative level, to look for message text in
const logged = vi.hoisted(() => [] as string[]);
vi.mock("../../utils/logger.ts", () => {
  const sink = new Writable({
    write(chunk, _encoding, done) {
      logged.push(String(chunk));
      done();
    },
  });
  return { logger: pino({ level: "trace" }, sink) };
});
vi.hoisted(() => {
  process.env.UPLOAD_DRIVER = "memory";
});
const { default: app } = await import("../../app.ts");
const { sweepOnce } = await import("../../services/sweeper.service.ts");
const { readPrivateFromMemory } = await import("../../services/memoryUpload.service.ts");

useTestDb();
const { connect, waitFor, record } = useSocketServer();
const open: CryptoUser[] = [];
afterEach(() => {
  open.splice(0).forEach((u) => u.engine.close());
  logged.length = 0;
});

const ready = async (user: TestUser): Promise<CryptoUser> => {
  const set = await setUpEncryption(user);
  open.push(set);
  return set;
};
const pair = async () => {
  const [a, b] = [await createTestUser({ name: "Ana" }), await createTestUser({ name: "Ben" })];
  const ana = await ready(a);
  const ben = await ready(b);
  const chat = await createDirectChat(a, b);
  return { ana, ben, chat };
};
const post = (user: Pick<TestUser, "accessToken">, path: string, body: object = {}) =>
  request(app).post(`/api${path}`).set(authHeader(user)).send(body);

describe("encrypted direct chats", () => {
  it("start encrypted when both have it set up, and both can read them", async () => {
    const { ana, ben, chat } = await pair();
    expect(chat.encryptedAt).toEqual(expect.any(String));

    const hello = await sendEncrypted(ana, ben.user, chat._id, "Lunch at one?");
    expect(hello).toMatchObject({ type: "encrypted", content: "" });
    const reply = await sendEncrypted(ben, ana.user, chat._id, "Yes!", hello._id);

    await Promise.all([ana.engine.sync(), ben.engine.sync()]);
    const list = await listMessages(ben.user, chat._id);
    const texts = list.filter((m) => m.type === "encrypted");
    expect(await textOf(ben.engine, texts[0])).toBe("Lunch at one?");
    expect(await textOf(ana.engine, texts[1])).toBe("Yes!");
    // The quote carries what a device needs to open it, and no text
    expect(reply.replyTo).toMatchObject({
      content: "",
      encrypted: { ciphertext: hello.encrypted!.ciphertext, clientId: hello.clientId },
    });
    // It says so in the chat
    expect(list[0].system).toMatchObject({ event: "encryption_on" });
  });

  it("can be turned on in an older chat once both are ready, for good", async () => {
    const a = await createTestUser();
    const b = await createTestUser();
    const chat = await createDirectChat(a, b);
    expect(chat).toMatchObject({ encryptedAt: null });
    expect(chat.canEncrypt).toBeUndefined();
    await post(a, `/chats/${chat._id}/messages`, { content: "from before" }).expect(201);
    expect((await post(a, `/chats/${chat._id}/encryption`)).status).toBe(409);

    const ana = await ready(a);
    expect((await post(a, `/chats/${chat._id}/encryption`)).status).toBe(409);
    const socket = await connect(a);
    const updates = record<ChatDTO>(socket, "chat:updated");
    const ben = await ready(b);
    await vi.waitFor(() => expect(updates.at(-1)).toMatchObject({ canEncrypt: true }));

    const on = await post(b, `/chats/${chat._id}/encryption`).expect(200);
    expect(on.body.data.encryptedAt).toEqual(expect.any(String));
    expect(on.body.data.canEncrypt).toBeUndefined();
    // Asking twice changes nothing
    await post(a, `/chats/${chat._id}/encryption`).expect(200);

    const message = await sendEncrypted(ana, b, chat._id, "from after");
    await ben.engine.sync();
    expect(await textOf(ben.engine, message)).toBe("from after");
    const list = await listMessages(a, chat._id);
    expect(list.map((m) => m.system?.event ?? m.type)).toEqual([
      "text",
      "encryption_on",
      "encrypted",
    ]);
    expect(list[0].content).toBe("from before");
  });

  it("refuses readable text and photos there, and ciphertext anywhere else", async () => {
    const { ana, ben, chat } = await pair();
    const plain = await post(ana.user, `/chats/${chat._id}/messages`, { content: "oops" });
    expect(plain.status).toBe(409);
    expect(plain.body.data.errors).toEqual(["encryption_required"]);
    await request(app)
      .post(`/api/chats/${chat._id}/messages/image`)
      .set(authHeader(ana.user))
      .attach("image", makePng(), { filename: "p.png", contentType: "image/png" })
      .expect(409);
    const socket = await connect(ana.user);
    const ack = await socket.emitWithAck("message:send", { chatId: chat._id, content: "oops" });
    expect(ack).toMatchObject({ ok: false });
    expect(await Message.countDocuments({ type: { $ne: "system" } })).toBe(0);

    const encrypted = await ana.engine.encrypt(chat._id, ben.user._id, "client-0001", {
      type: "text",
      text: "x",
    });
    const carol = await createTestUser();
    const other = await createDirectChat(ana.user, carol);
    const group = await createGroupChat(ana.user, [ben.user, carol]);
    for (const id of [other._id, group._id]) {
      const res = await post(ana.user, `/chats/${id}/messages`, {
        encrypted,
        clientId: "client-0001",
      });
      expect(res.status).toBe(409);
    }
    expect((await post(ana.user, `/chats/${group._id}/encryption`)).status).toBe(400);

    // Neither, both, no id, or something that isn't ciphertext
    const url = `/chats/${chat._id}/messages`;
    for (const body of [
      {},
      { content: "hi", encrypted, clientId: "client-0002" },
      { encrypted },
      { encrypted: { ...encrypted, ciphertext: '{"text":"hi"}' }, clientId: "client-0002" },
      { encrypted: { ...encrypted, commitment: "hi" }, clientId: "client-0002" },
    ]) {
      expect((await post(ana.user, url, body)).status).toBe(422);
    }
  });

  it("are edited as new ciphertext, and only by their sender", async () => {
    const { ana, ben, chat } = await pair();
    const message = await sendEncrypted(ana, ben.user, chat._id, "helo");
    const encrypted = await ana.engine.encrypt(chat._id, ben.user._id, message.clientId!, {
      type: "text",
      text: "hello",
    });
    const socket = await connect(ben.user);
    const heard = waitFor<MessageDTO>(socket, "message:updated");
    const patch = (user: TestUser, body: object) =>
      request(app).patch(`/api/messages/${message._id}`).set(authHeader(user)).send(body);
    expect((await patch(ben.user, { encrypted })).status).toBe(403);
    expect((await patch(ana.user, { content: "readable" })).status).toBe(409);
    await patch(ana.user, { encrypted }).expect(200);
    const updated = await heard;
    expect(updated.editedAt).toEqual(expect.any(String));
    await ben.engine.sync();
    expect(await textOf(ben.engine, updated)).toBe("hello");
  });

  it("leave nothing behind when deleted", async () => {
    const { ana, ben, chat } = await pair();
    const message = await sendEncrypted(ana, ben.user, chat._id, "forget this");
    const reply = await sendEncrypted(ben, ana.user, chat._id, "what?", message._id);
    await request(app).delete(`/api/messages/${message._id}`).set(authHeader(ana.user)).expect(200);
    const stored = await Message.findById(message._id).lean();
    expect(stored!.encrypted).toBeUndefined();
    const list = await listMessages(ben.user, chat._id);
    const quote = list.find((m) => m._id === reply._id)!.replyTo!;
    expect(quote).toMatchObject({ isDeleted: true });
    expect(quote.encrypted).toBeUndefined();
  });
});

describe("what the server can see", () => {
  it("finds no message text, photo or phrase in the whole database or the logs", async () => {
    const { ana, ben, chat } = await pair();
    const SECRET = "xylophone-under-the-bridge";
    const photo = makePng();

    const message = await sendEncrypted(ana, ben.user, chat._id, SECRET);
    await sendEncrypted(ben, ana.user, chat._id, `re ${SECRET}`, message._id);
    const { data, info } = ana.engine.encryptFile(photo);
    const clientId = newClientId();
    const envelope = await ana.engine.encrypt(chat._id, ben.user._id, clientId, {
      type: "photo",
      photo: { info, mime: "image/png", w: 1, h: 1 },
    });
    await request(app)
      .post(`/api/chats/${chat._id}/messages/encrypted-photo`)
      .set(authHeader(ana.user))
      .field({ clientId, ...envelope })
      .attach("file", Buffer.from(data), { filename: "p", contentType: "application/octet-stream" })
      .expect(201);
    await ben.engine.sync();
    await Promise.all([ana.engine.backUp(), ben.engine.backUp()]);
    // Things that go wrong get logged too
    await post(ana.user, `/chats/${chat._id}/messages`, { encrypted: envelope }).expect(422);

    const collections = await mongoose.connection.db!.collections();
    const dump: string[] = [];
    for (const c of collections) dump.push(JSON.stringify(await c.find({}).toArray()));
    const everything = [...dump, ...logged].join("\n");
    expect(logged.length).toBeGreaterThan(10);
    expect(await CryptoBackupKey.countDocuments()).toBeGreaterThan(0);
    expect(everything).toContain(message.encrypted!.ciphertext.slice(60, 100));

    const fileKey = JSON.parse(info).key.k;
    for (const secret of [SECRET, ana.phrase, ben.phrase, fileKey, photo.toString("base64")]) {
      for (const form of [secret, Buffer.from(secret).toString("base64").slice(4, 24)]) {
        expect(everything).not.toContain(form);
      }
    }
    const stored = await Message.findOne({ "image.publicId": { $exists: true } }).lean();
    const file = readPrivateFromMemory(stored!.image!.publicId!)!;
    expect(file.bytes.equals(photo)).toBe(false);
    expect(file.mime).toBe("application/octet-stream");
  });

  it("serves an encrypted photo as bytes, to the people in the chat only", async () => {
    const { ana, ben, chat } = await pair();
    const photo = makePng();
    const { data, info } = ana.engine.encryptFile(photo);
    const clientId = newClientId();
    const envelope = await ana.engine.encrypt(chat._id, ben.user._id, clientId, {
      type: "photo",
      photo: { info, mime: "image/png", w: 1, h: 1 },
    });
    const send = (bytes: Buffer, fields: object = {}) =>
      request(app)
        .post(`/api/chats/${chat._id}/messages/encrypted-photo`)
        .set(authHeader(ana.user))
        .field({ clientId, ...envelope, ...fields })
        .attach("file", bytes, { filename: "p", contentType: "application/octet-stream" });
    // A photo that somebody forgot to encrypt
    expect((await send(photo)).status).toBe(415);
    const sent = (await send(Buffer.from(data)).expect(201)).body.data as MessageDTO;

    const [forBen] = (await listMessages(ben.user, chat._id)).filter((m) => m.encrypted?.file);
    const res = await request(app)
      .get(forBen.encrypted!.file!)
      .buffer()
      .parse((r, done) => {
        const parts: Buffer[] = [];
        r.on("data", (d: Buffer) => parts.push(d));
        r.on("end", () => done(null, Buffer.concat(parts)));
      })
      .expect(200);
    expect(res.headers["content-type"]).toContain("application/octet-stream");
    expect(res.headers["content-disposition"]).toBe("attachment");
    expect((res.body as Buffer).equals(Buffer.from(data))).toBe(true);

    // Photos can't be edited, and are gone when deleted
    const patch = await request(app)
      .patch(`/api/messages/${sent._id}`)
      .set(authHeader(ana.user))
      .send({ encrypted: envelope });
    expect(patch.status).toBe(400);
    const { publicId } = (await Message.findById(sent._id).lean())!.image!;
    await request(app).delete(`/api/messages/${sent._id}`).set(authHeader(ana.user)).expect(200);
    expect(readPrivateFromMemory(publicId!)).toBeNull();
    await request(app).get(forBen.encrypted!.file!).expect(404);
  });
});

describe("devices", () => {
  it("a second device joins with the phrase and reads what was sent before", async () => {
    const { ana, ben, chat } = await pair();
    const old = await sendEncrypted(ana, ben.user, chat._id, "last week");
    await ben.engine.sync();
    await ben.engine.backUp();
    const phoneLogin = { ...ben.user, ...(await loginAgain(ben.user)) };
    const phone = await unlockEncryption(phoneLogin, ben.phrase);
    expect(await textOf(phone, old)).toBe("last week");

    await ana.engine.sync();
    const next = await sendEncrypted(ana, ben.user, chat._id, "to both");
    for (const engine of [phone, ben.engine]) {
      await engine.sync();
      expect(await textOf(engine, next)).toBe("to both");
    }
    phone.close();
  });

  it("signing out takes the device off; the spare one collects keys until they're back", async () => {
    const { ana, ben, chat } = await pair();
    const socket = await connect(ana.user);
    const nudged = waitFor(socket, "crypto:sync");
    await request(app)
      .post("/api/auth/logout")
      .set("Cookie", ben.user.refreshCookie)
      .set(authHeader(ben.user));
    await nudged;
    expect(await CryptoDevice.countDocuments({ user: ben.user._id, spare: false })).toBe(0);
    expect(await CryptoDevice.countDocuments({ user: ben.user._id, spare: true })).toBe(1);

    await ana.engine.sync();
    const missed = await sendEncrypted(ana, ben.user, chat._id, "while you were out");
    const back = { ...ben.user, ...(await loginAgain(ben.user)) };
    const engine = await unlockEncryption(back, ben.phrase);
    expect(await textOf(engine, missed)).toBe("while you were out");
    engine.close();
  });

  it("a browser whose sign-in ran out keeps its device; one that was ended doesn't", async () => {
    const { ben } = await pair();
    const login = await loginAgain(ben.user);
    const ask = async (token: string) =>
      (
        await post({ accessToken: token }, "/crypto/open", {
          deviceId: ben.engine.deviceId,
        }).expect(200)
      ).body.data.device;
    // Its own sign-in is still running, so another can't take the device over
    expect(await ask(login.accessToken)).toBe("unknown");
    const device = await CryptoDevice.findOne({ user: ben.user._id, spare: false }).lean();
    await Session.updateOne({ _id: device!.session }, { expiresAt: new Date(0) });
    expect(await ask(login.accessToken)).toBe("known");
    await post({ accessToken: login.accessToken }, "/crypto/sync").expect(200);

    const again = await loginAgain(ben.user);
    await request(app)
      .post("/api/auth/logout-all")
      .set(authHeader(again))
      .set("Cookie", again.refreshCookie)
      .expect(200);
    const last = await loginAgain(ben.user);
    expect(await ask(last.accessToken)).toBe("unknown");
  });

  it("drops a device nobody has used for 90 days", async () => {
    const { ben } = await pair();
    const filter = { user: ben.user._id, spare: false };
    await CryptoDevice.updateOne(filter, { lastSeenAt: new Date(0) });
    await sweepOnce();
    expect(await CryptoDevice.countDocuments(filter)).toBe(1); // Still signed in
    await Session.deleteMany({ user: ben.user._id });
    await sweepOnce();
    expect(await CryptoDevice.countDocuments(filter)).toBe(0);
  });

  it("starting over replaces everything, needs a fresh sign-in, and tells the others", async () => {
    const { ana, ben, chat } = await pair();
    await sendEncrypted(ana, ben.user, chat._id, "before");
    const before = await ana.engine.safety(ben.user._id);
    await expect(setUpEncryption(ben.user)).rejects.toMatchObject({ status: 409 });

    await Session.updateMany(
      { user: ben.user._id },
      { $set: { createdAt: new Date(Date.now() - 60 * 60 * 1000) } },
      { timestamps: false, overwriteImmutable: true },
    );
    await expect(setUpEncryption(ben.user, true)).rejects.toMatchObject({ status: 403 });
    const login = { ...ben.user, ...(await loginAgain(ben.user)) };
    const again = await setUpEncryption(login, true);
    open.push(again);
    expect(await CryptoDevice.countDocuments({ user: ben.user._id, spare: false })).toBe(1);

    const notices = await listMessages(ana.user, chat._id);
    expect(notices.at(-1)!.system).toMatchObject({ event: "keys_changed" });
    await ana.engine.sync();
    const after = await ana.engine.safety(ben.user._id);
    expect(after.number).not.toBe(before.number);
    expect(after.changed).toBe(true);
    const message = await sendEncrypted(ana, ben.user, chat._id, "after");
    await again.engine.sync();
    expect(await textOf(again.engine, message)).toBe("after");
  });
});

describe("the key directory", () => {
  it("answers only about yourself and people you have a direct chat with", async () => {
    const { ana, ben } = await pair();
    const stranger = await ready(await createTestUser());
    const ask = async (who: CryptoUser, about: CryptoUser) =>
      (await post(who.user, "/crypto/keys/query", { users: [about.user._id] }).expect(200)).body
        .data;
    expect(Object.keys((await ask(ana, ben)).master_keys)).toHaveLength(1);
    const nothing = await ask(ana, stranger);
    expect(nothing.master_keys).toEqual({});
    expect(nothing.device_keys).toEqual({ [`@${stranger.user._id}:c2v`]: {} });
    // Their own second identity key is nobody else's to see
    expect((await ask(ana, ben)).user_signing_keys).toEqual({});

    const claimed = await post(ana.user, "/crypto/keys/claim", {
      one_time_keys: {
        [`@${stranger.user._id}:c2v`]: { [stranger.engine.deviceId]: "signed_curve25519" },
      },
    }).expect(200);
    expect(claimed.body.data.one_time_keys).toEqual({});
  });

  it("gives each one-time key once, then the fallback key", async () => {
    const { ana, ben } = await pair();
    const { deviceId } = ben.engine;
    const claim = async () => {
      const res = await post(ana.user, "/crypto/keys/claim", {
        one_time_keys: { [`@${ben.user._id}:c2v`]: { [deviceId]: "signed_curve25519" } },
      }).expect(200);
      return Object.keys(res.body.data.one_time_keys[`@${ben.user._id}:c2v`][deviceId])[0];
    };
    const several = await Promise.all([claim(), claim(), claim(), claim()]);
    expect(new Set(several).size).toBe(4);
    await CryptoOneTimeKey.deleteMany({ deviceId });
    expect(await claim()).toBe(await claim());
    const sync = await post(ben.user, "/crypto/sync").expect(200);
    expect(sync.body.data).toMatchObject({ oneTimeKeys: 0, unusedFallback: false });
    // The device notices and makes more
    await ben.engine.sync();
    expect(await CryptoOneTimeKey.countDocuments({ deviceId })).toBeGreaterThan(20);
  });

  it("passes nothing on from someone they blocked, or for a device that isn't there", async () => {
    const { ana, ben } = await pair();
    const event = (person: string, device: string) => ({
      type: "m.room.encrypted",
      messages: { [`@${person}:c2v`]: { [device]: { ciphertext: "x" } } },
    });
    await CryptoEvent.deleteMany({});
    await post(ana.user, "/crypto/to-device", event(ben.user._id, "NOSUCHDEVICE")).expect(200);
    expect(await CryptoEvent.countDocuments()).toBe(0);
    await post(ana.user, "/crypto/to-device", event(ben.user._id, ben.engine.deviceId)).expect(200);
    expect(await CryptoEvent.countDocuments()).toBe(1);
    await post(ben.user, `/users/block/${ana.user._id}`).expect(200);
    await post(ana.user, "/crypto/to-device", event(ben.user._id, ben.engine.deviceId)).expect(200);
    expect(await CryptoEvent.countDocuments()).toBe(1);
  });

  it("refuses keys that belong to someone else, and calls without a device", async () => {
    const { ana, ben } = await pair();
    const mine = await CryptoIdentity.findOne({ user: ana.user._id }).lean();
    const res = await post(ben.user, "/crypto/setup", {
      keys: {
        master: mine!.master,
        selfSigning: mine!.selfSigning,
        userSigning: mine!.userSigning,
      },
      sealed: mine!.sealed,
      backupKey: mine!.backupKey,
      replace: true,
    });
    expect(res.status).toBe(400);
    const login = await loginAgain(ben.user);
    expect((await post(login, "/crypto/sync")).status).toBe(404);
    expect((await request(app).post("/api/crypto/sync")).status).toBe(401);
  });
});

describe("reports, export and deletion", () => {
  it("a report proves what an encrypted message said, and can't be made up", async () => {
    const { ana, ben, chat } = await pair();
    const before = await sendEncrypted(ben, ana.user, chat._id, "leave me alone");
    const message = await sendEncrypted(ana, ben.user, chat._id, "an awful thing");
    await ben.engine.sync();
    const proofOf = async (dto: MessageDTO) => ({
      messageId: dto._id,
      ...(await ben.engine.decrypt(sealed(dto))).proof!,
    });
    const report = (reveal?: object[]) =>
      post(ben.user, "/reports", {
        targetType: "message",
        targetId: message._id,
        reason: "harassment",
        ...(reveal && { reveal }),
      });
    const proof = await proofOf(message);
    expect((await report()).status).toBe(400);
    const forged = { ...proof, payload: proof.payload.replace("awful", "worse") };
    expect((await report([forged])).status).toBe(400);
    // Another message's proof under this one's id
    expect((await report([{ ...(await proofOf(before)), messageId: message._id }])).status).toBe(
      400,
    );
    await report([proof]).expect(201);

    const admin = await createTestUser();
    await makeAdmin(admin);
    const res = await request(app).get("/api/reports").set(authHeader(admin)).expect(200);
    const [shown] = res.body.data.reports;
    expect(shown.message.content).toBe("an awful thing");
    // Context the reporter didn't reveal stays unread
    const context = shown.evidence.map((e: { type: string; content: string }) => [
      e.type,
      e.content,
    ]);
    expect(context.slice(-2)).toEqual([
      ["encrypted", ""],
      ["text", "an awful thing"],
    ]);
  });

  it("the export has ciphertext for the app to open, and deleting the account takes it all", async () => {
    const { ana, ben, chat } = await pair();
    await sendEncrypted(ana, ben.user, chat._id, "mine");
    const res = await request(app)
      .get("/api/users/me/export")
      .set(authHeader(ana.user))
      .expect(200);
    const [message] = res.body.messages;
    expect(message.text).toBeUndefined();
    expect(message.encrypted).toMatchObject({ file: null, clientId: expect.any(String) });

    await request(app)
      .delete("/api/users/me")
      .set(authHeader(ana.user))
      .send({ password: ana.user.password, deleteMessages: true })
      .expect(200);
    const mine = { user: ana.user._id };
    expect(await CryptoIdentity.countDocuments(mine)).toBe(0);
    expect(await CryptoDevice.countDocuments(mine)).toBe(0);
    expect(await CryptoOneTimeKey.countDocuments(mine)).toBe(0);
    expect(await Message.countDocuments({ encrypted: { $exists: true } })).toBe(0);
  });

  it("disappearing messages take their ciphertext with them", async () => {
    const { ana, ben, chat } = await pair();
    const message = await sendEncrypted(ana, ben.user, chat._id, "soon gone");
    await Message.updateOne({ _id: message._id }, { expiresAt: new Date(Date.now() - 1000) });
    await sweepOnce();
    expect(await Message.findById(message._id)).toBeNull();
  });
});
