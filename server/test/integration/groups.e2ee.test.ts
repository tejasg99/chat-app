import { Writable } from "node:stream";
import mongoose from "mongoose";
import pino from "pino";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CryptoDevice } from "../../models/crypto.model.ts";
import { GroupRoster } from "../../models/groupRoster.model.ts";
import { useTestDb } from "../helpers/db.ts";
import { createTestUser, loginAgain, type TestUser } from "../helpers/auth.ts";
import { allowGroupAdds, authHeader, createGroupChat, listMessages } from "../helpers/chat.ts";
import {
  newClientId,
  refOf,
  setUpEncryption,
  textOf,
  unlockEncryption,
  type CryptoUser,
  type Engine,
} from "../helpers/e2ee.ts";
import { makePng } from "../helpers/images.ts";
import { useSocketServer } from "../helpers/sockets.ts";
import type { ChatDTO, GroupInviteDTO, MessageDTO } from "../../types/index.ts";

// Milestone 16: encrypted groups, with the web app's real encryption code against this API.
// What a cheating server can't do is tested in client/lib/e2ee/groups.test.ts.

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

useTestDb();
const { connect, waitFor } = useSocketServer();
const open: CryptoUser[] = [];
afterEach(() => {
  open.splice(0).forEach((u) => u.engine.close());
  logged.length = 0;
});

type Login = Pick<TestUser, "accessToken">;
const call = (
  user: Login,
  method: "get" | "post" | "put" | "delete",
  path: string,
  body?: object,
) => request(app)[method](`/api/chats${path}`).set(authHeader(user)).send(body);
const ready = async (name: string): Promise<CryptoUser> => {
  const user = await createTestUser({ name });
  await allowGroupAdds(user);
  const set = await setUpEncryption(user);
  open.push(set);
  return set;
};
const seen = async (who: Login, chatId: string): Promise<ChatDTO> =>
  (await call(who, "get", `/${chatId}`).expect(200)).body.data;
const refFor = async (who: Login, chatId: string) => refOf(await seen(who, chatId));

/** Signs a change on someone's device, as their app does. */
const sign = async ({ engine, user }: CryptoUser, chatId: string, change: object) =>
  engine.groups.sign(await refFor(user, chatId), change);

const NAME = "Zeppelin restoration society";

/** Ana's encrypted group with Ben and Cleo */
const start = async () => {
  const [ana, ben, cleo] = [await ready("Ana"), await ready("Ben"), await ready("Cleo")];
  const ids = [ben.user._id, cleo.user._id];
  const res = await call(ana.user, "post", "/group", { members: ids, encrypted: true }).expect(201);
  const chat = res.body.data as ChatDTO;
  const profile = { name: NAME, photo: null };
  const roster = await sign(ana, chat._id, { add: ids, profile });
  await call(ana.user, "post", `/${chat._id}/roster`, roster).expect(200);
  return { ana, ben, cleo, id: chat._id, chat };
};

const post = async (from: { user: Login; engine: Engine }, chatId: string, text: string) => {
  const clientId = newClientId();
  const { epoch, ...encrypted } = await from.engine.groups.encrypt(
    await refFor(from.user, chatId),
    clientId,
    { type: "text", text },
  );
  return call(from.user, "post", `/${chatId}/messages`, { encrypted, epoch, clientId });
};
const send = async (from: { user: Login; engine: Engine }, chatId: string, text: string) =>
  (await post(from, chatId, text).then((r) => (expect(r.status).toBe(201), r))).body
    .data as MessageDTO;
const read = async (engine: Engine, message: MessageDTO) => {
  await engine.sync();
  return textOf(engine, message);
};

describe("encrypted groups", () => {
  it("start encrypted, without telling the server their name", async () => {
    const { ana, ben, cleo, id, chat } = await start();
    expect(chat).toMatchObject({ epoch: 0, encryptedAt: expect.any(String) });
    expect(chat.name).toBeFalsy();
    const hello = await send(ana, id, "hello all");
    const reply = await send(ben, id, "hi");
    for (const { engine } of [ana, ben, cleo]) {
      expect(await read(engine, hello)).toBe("hello all");
      expect(await read(engine, reply)).toBe("hi");
    }
    const view = await cleo.engine.groups.view(await refFor(cleo.user, id));
    expect(view).toMatchObject({ status: "ok", profile: { name: NAME }, unconfirmed: [] });
  });

  it("can't be written to until the list is signed, readably, or for an older list", async () => {
    const [ana, ben, cleo] = [await ready("Ana"), await ready("Ben"), await ready("Cleo")];
    const ids = [ben.user._id, cleo.user._id];
    const { body } = await call(ana.user, "post", "/group", { members: ids, encrypted: true });
    const id = body.data._id as string;
    const fake = {
      encrypted: {
        ciphertext: "x",
        commitment: "x",
      },
    };
    expect((await call(ana.user, "post", `/${id}/messages`, fake)).status).toBeGreaterThan(400);
    await expect(post(ana, id, "too soon")).rejects.toMatchObject({ code: "missing" });
    const roster = await sign(ana, id, { add: ids });
    await call(ana.user, "post", `/${id}/roster`, roster).expect(200);

    const plain = await call(ana.user, "post", `/${id}/messages`, { content: "oops" });
    expect(plain.body.data.errors).toEqual(["encryption_required"]);

    // Encrypted just before Cleo is removed, sent just after
    const { epoch, ...encrypted } = await ben.engine.groups.encrypt(
      await refFor(ben.user, id),
      "client-late",
      { type: "text", text: "late" },
    );
    const without = await sign(ana, id, { remove: [cleo.user._id] });
    await call(ana.user, "delete", `/${id}/members/${cleo.user._id}`, { roster: without }).expect(
      200,
    );
    const message = { chatId: id, encrypted, epoch, clientId: "client-late" };
    const late = await call(ben.user, "post", `/${id}/messages`, message);
    expect(late.status).toBe(409);
    expect(late.body.data.errors).toEqual(["roster_changed"]);
    const socket = await connect(ben.user);
    expect(await socket.emitWithAck("message:send", message)).toMatchObject({
      ok: false,
      code: "roster_changed",
    });
  });

  it("a removed member reads nothing new, someone added nothing old", async () => {
    const { ana, ben, cleo, id } = await start();
    const old = await send(ben, id, "old");
    const dev = await ready("Dev"); // Shares no chat with Ana
    const members = [dev.user._id];
    await expect(sign(ana, id, { add: members })).rejects.toMatchObject({ code: "no-device" });
    await call(ben.user, "post", `/${id}/members/prepare`, { members }).expect(403);
    await call(ana.user, "post", `/${id}/members/prepare`, { members }).expect(200);
    const missing = await call(ana.user, "post", `/${id}/members`, { members });
    expect(missing.body.data.errors).toEqual(["group_signature_required"]);
    const roster = await sign(ana, id, { add: members });
    await call(ana.user, "post", `/${id}/members`, { members, roster }).expect(200);

    const middle = await send(ben, id, "with Dev");
    expect(await read(dev.engine, middle)).toBe("with Dev");
    expect(await read(dev.engine, old)).toBeUndefined();
    expect(await read(cleo.engine, middle)).toBe("with Dev");
    expect((await listMessages(dev.user, id)).some((m) => m._id === old._id)).toBe(false);
    const view = await dev.engine.groups.view(await refFor(dev.user, id));
    expect(view.profile?.name).toBe(NAME);

    const gone = await sign(ana, id, { remove: [cleo.user._id] });
    await call(ana.user, "delete", `/${id}/members/${cleo.user._id}`, { roster: gone }).expect(200);
    const after = await send(ben, id, "without Cleo");
    expect(await read(dev.engine, after)).toBe("without Cleo");
    expect(await read(cleo.engine, after)).toBeUndefined();
    await call(cleo.user, "get", `/${id}/roster`).expect(403);
  });

  it("two admins at once: the second signs again on top", async () => {
    const { ana, ben, cleo, id } = await start();
    const promote = await sign(ana, id, { promote: ben.user._id });
    await call(ana.user, "put", `/${id}/admins/${ben.user._id}`, { roster: promote }).expect(200);
    const dev = await ready("Dev");
    const members = [dev.user._id];
    await call(ben.user, "post", `/${id}/members/prepare`, { members }).expect(200);
    const [remove, add] = await Promise.all([
      sign(ana, id, { remove: [cleo.user._id] }),
      sign(ben, id, { add: members }),
    ]);
    const answers = await Promise.all([
      call(ana.user, "delete", `/${id}/members/${cleo.user._id}`, { roster: remove }),
      call(ben.user, "post", `/${id}/members`, { members, roster: add }),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    if (answers[0].status === 409) {
      const roster = await sign(ana, id, { remove: [cleo.user._id] });
      await call(ana.user, "delete", `/${id}/members/${cleo.user._id}`, { roster }).expect(200);
    } else {
      const roster = await sign(ben, id, { add: members });
      await call(ben.user, "post", `/${id}/members`, { members, roster }).expect(200);
    }
    const message = await send(ana, id, "settled");
    expect(await read(dev.engine, message)).toBe("settled");
    expect(await read(cleo.engine, message)).toBeUndefined();
    expect((await seen(ana.user, id)).epoch).toBe(4);
  });

  it("takes only lists that match the change and carry the admin's signature", async () => {
    const { ana, ben, cleo, id } = await start();
    const good = await sign(ana, id, { remove: [cleo.user._id] });
    const url = `/${id}/members/${cleo.user._id}`;
    // Says something else than what's asked
    const other = await sign(ana, id, { remove: [ben.user._id] });
    expect((await call(ana.user, "delete", url, { roster: other })).status).toBe(409);
    const flipped = good.signature[0] === "A" ? "B" : "A";
    const forged = { ...good, signature: flipped + good.signature.slice(1) };
    expect((await call(ana.user, "delete", url, { roster: forged })).status).toBe(400);
    expect((await call(ben.user, "post", `/${id}/roster`, good)).status).toBe(403);
    expect(await GroupRoster.countDocuments({ chat: id })).toBe(1);
    // Old ways of changing a group would tell the server what it shouldn't know
    await request(app)
      .patch(`/api/chats/${id}`)
      .set(authHeader(ana.user))
      .send({ name: "Readable" })
      .expect(409);
  });

  it("anyone can leave without a signature, and an admin's app tidies up", async () => {
    const { ana, ben, id } = await start();
    await call(ben.user, "delete", `/${id}/members/${ben.user._id}`).expect(200);
    const message = await send(ana, id, "Ben left");
    expect(await read(ben.engine, message)).toBeUndefined();
    const { gone } = await ana.engine.groups.view(await refFor(ana.user, id));
    expect(gone).toEqual([ben.user._id]);
    const roster = await sign(ana, id, { remove: gone });
    await call(ana.user, "post", `/${id}/roster`, roster).expect(200);
  });

  it("the last admin leaves the group to the person they signed for", async () => {
    const { ana, ben, cleo, id } = await start();
    await cleo.engine.groups.view(await refFor(cleo.user, id));
    const roster = await sign(ana, id, { remove: [ana.user._id], promote: cleo.user._id });
    await call(ana.user, "delete", `/${id}/members/${ana.user._id}`, { roster }).expect(200);
    const chat = await seen(cleo.user, id);
    expect(chat.admins).toEqual([cleo.user._id]);
    expect(await cleo.engine.groups.view(refOf(chat))).toMatchObject({
      status: "ok",
      canSign: true,
    });
    expect(await read(ben.engine, await send(cleo, id, "mine now"))).toBe("mine now");
  });

  it("someone invited sees the name before joining, and messages from then on", async () => {
    const { ana, id } = await start();
    const dev = await ready("Dev");
    await mongoose.connection
      .collection("users")
      .updateOne(
        { _id: new mongoose.Types.ObjectId(dev.user._id) },
        { $set: { "privacy.groups": "contacts" } },
      );
    const members = [dev.user._id];
    await call(ana.user, "post", `/${id}/members/prepare`, { members }).expect(200);
    const roster = await sign(ana, id, { add: members });
    await call(ana.user, "post", `/${id}/members`, { members, roster }).expect(200);
    const [invite] = (await call(dev.user, "get", "/invites").expect(200)).body
      .data as GroupInviteDTO[];
    expect(invite.name).toBe("");
    await dev.engine.sync();
    expect(await dev.engine.groups.openProfile(id, invite.profile)).toMatchObject({ name: NAME });

    const before = await send(ana, id, "not yet");
    await call(dev.user, "post", `/${id}/invite/accept`).expect(200);
    const after = await send(ana, id, "welcome");
    expect(await read(dev.engine, before)).toBeUndefined();
    expect(await read(dev.engine, after)).toBe("welcome");
  });

  it("a new device of a member reads from then on, and the backup brings the rest", async () => {
    const { ana, ben, id } = await start();
    const old = await send(ana, id, "earlier");
    await ben.engine.sync();
    await ben.engine.backUp();
    const login = { ...ben.user, ...(await loginAgain(ben.user)) };
    const phone = await unlockEncryption(login, ben.phrase);
    expect(await textOf(phone, old)).toBe("earlier");
    await ana.engine.sync();
    expect(await read(phone, await send(ana, id, "to both"))).toBe("to both");
    phone.close();
  });
});

describe("switching a group over", () => {
  it("waits until every member's app can read it, then takes everyone along", async () => {
    const [ana, ben] = [await ready("Ana"), await ready("Ben")];
    const cleo = await createTestUser({ name: "Cleo" });
    const { _id: id } = await createGroupChat(ana.user, [ben.user, cleo], NAME);
    expect((await seen(ana.user, id)).encryptionWaitsFor).toMatchObject([{ _id: cleo._id }]);
    expect((await seen(ben.user, id)).encryptionWaitsFor).toBeUndefined();

    const socket = await connect(ana.user);
    const updated = waitFor<ChatDTO>(socket, "chat:updated");
    const cleoReady = await setUpEncryption(cleo);
    open.push(cleoReady);
    expect((await updated).canEncrypt).toBe(true);

    // An app from before this milestone doesn't say it can handle groups
    await CryptoDevice.updateOne({ user: ben.user._id, spare: false }, { groups: false });
    const { refreshGroupReadiness } = await import("../../services/cryptoDevice.service.ts");
    await refreshGroupReadiness(ben.user._id);
    expect((await seen(ana.user, id)).encryptionWaitsFor).toMatchObject([{ _id: ben.user._id }]);
    const everyone = [ana, ben, cleoReady].map((p) => p.user._id);
    const change = { add: everyone, profile: { name: NAME, photo: null } };
    const early = await sign(ana, id, change);
    expect((await call(ana.user, "post", `/${id}/encryption`, { roster: early })).status).toBe(409);
    // ...unless nobody has used it for two weeks
    await CryptoDevice.updateOne(
      { user: ben.user._id, spare: false },
      { lastSeenAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000) },
    );
    await sweepOnce();
    expect((await seen(ana.user, id)).canEncrypt).toBe(true);

    expect((await call(ben.user, "post", `/${id}/encryption`, { roster: early })).status).toBe(403);
    const partial = await sign(ana, id, { ...change, add: everyone.slice(0, 2) });
    expect((await call(ana.user, "post", `/${id}/encryption`, { roster: partial })).status).toBe(
      409,
    );
    const roster = await sign(ana, id, change);
    await call(ana.user, "post", `/${id}/encryption`, { roster }).expect(200);
    const chat = await seen(cleo, id);
    expect(chat.name).toBeFalsy();
    expect(await read(cleoReady.engine, await send(ana, id, "private now"))).toBe("private now");
  });

  it("new groups say when someone isn't ready, before anything is made", async () => {
    const [ana, ben] = [await ready("Ana"), await ready("Ben")];
    const cleo = await createTestUser();
    const members = [ben.user._id, cleo._id];
    const res = await call(ana.user, "post", "/group", { members, encrypted: true });
    expect(res.status).toBe(409);
    expect(res.body.data.errors).toEqual(["not_ready"]);
    expect((await call(ana.user, "get", "/")).body.data).toEqual([]);
    const named = { members, encrypted: true, name: NAME };
    expect((await call(ana.user, "post", "/group", named)).status).toBe(422);
  });
});

describe("what the server can see", () => {
  it("finds no text, photo or name of a group in the whole database or the logs", async () => {
    const { ana, ben, cleo, id } = await start();
    const SECRET = "xylophone-under-the-bridge";
    const message = await send(ana, id, SECRET);
    await send(ben, id, `re ${SECRET}`);

    // The group's photo
    const picture = makePng(5, 5);
    const { data, info } = ana.engine.encryptFile(picture);
    const photo = { info, mime: "image/png", w: 5, h: 5 };
    const roster = await sign(ana, id, { profile: { name: NAME, photo } });
    const put = (user: Login) =>
      request(app)
        .put(`/api/chats/${id}/profile`)
        .set(authHeader(user))
        .field({ ...roster, change: "photo", photo: "new" } as Record<string, string>)
        .attach("file", Buffer.from(data), {
          filename: "file",
          contentType: "application/octet-stream",
        });
    expect((await put(ben.user)).status).toBe(403);
    expect((await put(ana.user)).status).toBe(200);
    await cleo.engine.sync();
    const view = await cleo.engine.groups.view(await refFor(cleo.user, id));
    expect(view.profile).toMatchObject({ name: NAME, photo: { info } });
    const bytes = (user: Login) =>
      call(user, "get", `/${id}/photo`)
        .buffer()
        .parse((r, done) => {
          const parts: Buffer[] = [];
          r.on("data", (d: Buffer) => parts.push(d));
          r.on("end", () => done(null, Buffer.concat(parts)));
        });
    expect(((await bytes(cleo.user).expect(200)).body as Buffer).equals(Buffer.from(data))).toBe(
      true,
    );
    expect((await bytes(await createTestUser())).status).toBe(404);

    // A photo sent to the group
    const clientId = newClientId();
    const { epoch, ...envelope } = await ana.engine.groups.encrypt(
      await refFor(ana.user, id),
      clientId,
      { type: "photo", photo },
    );
    await request(app)
      .post(`/api/chats/${id}/messages/encrypted-photo`)
      .set(authHeader(ana.user))
      .field({ clientId, epoch: String(epoch), ...envelope })
      .attach("file", Buffer.from(data), { filename: "p", contentType: "application/octet-stream" })
      .expect(201);
    await Promise.all([ana, ben, cleo].map(({ engine }) => engine.sync()));
    await Promise.all([ana, ben, cleo].map(({ engine }) => engine.backUp()));
    // Things that go wrong get logged too
    await call(ana.user, "post", `/${id}/messages`, { encrypted: envelope }).expect(422);

    const dump: string[] = [];
    for (const c of await mongoose.connection.db!.collections()) {
      dump.push(JSON.stringify(await c.find({}).toArray()));
    }
    const everything = [...dump, ...logged].join("\n");
    expect(logged.length).toBeGreaterThan(10);
    expect(everything).toContain(message.encrypted!.ciphertext.slice(60, 100));
    const fileKey = JSON.parse(info).key.k;
    const secrets = [SECRET, NAME, ana.phrase, cleo.phrase, fileKey, picture.toString("base64")];
    for (const secret of secrets) {
      for (const form of [secret, Buffer.from(secret).toString("base64").slice(4, 24)]) {
        expect(everything).not.toContain(form);
      }
    }
  });
});
