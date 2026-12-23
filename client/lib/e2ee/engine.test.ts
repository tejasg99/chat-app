// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeCryptoServer } from "@/test/fakeCryptoServer";
import { decryptFile, E2eeEngine, newDeviceId, safetyNumber, type SealedMessage } from "./engine";
import { newPhrase, recoveryKeys } from "./recovery";

/** Two or more people, each with one or more devices, through the real library. */
const CHAT = "665000000000000000000001";
let server: FakeCryptoServer;
let engines: E2eeEngine[];
let n = 0;

beforeEach(() => {
  server = new FakeCryptoServer();
  engines = [];
});
afterEach(() => engines.splice(0).forEach((e) => e.close()));

async function device(userId: string): Promise<E2eeEngine> {
  const deviceId = newDeviceId();
  const engine = await E2eeEngine.open({
    userId,
    deviceId,
    transport: server.transport(userId, deviceId),
  });
  engines.push(engine);
  return engine;
}

async function newPerson(userId: string) {
  const phrase = newPhrase();
  const engine = await device(userId);
  await engine.setup(await recoveryKeys(phrase, userId));
  await engine.sync();
  return { userId, phrase, engine };
}

/** Another device of someone who already set up. */
async function addDevice(person: { userId: string; phrase: string }) {
  const engine = await device(person.userId);
  const keys = await recoveryKeys(person.phrase, person.userId);
  const account = await server.transport(person.userId, engine.deviceId).account(null);
  expect(await engine.unlock(keys, account)).toBe(true);
  await engine.sync();
  return engine;
}

async function send(from: E2eeEngine, fromId: string, toId: string, text: string) {
  const clientId = `client-${++n}`;
  const envelope = await from.encrypt(CHAT, toId, clientId, { type: "text", text });
  const message: SealedMessage = { id: `m${n}`, chatId: CHAT, senderId: fromId, clientId, ...envelope };
  return message;
}

const textOf = async (engine: E2eeEngine, message: SealedMessage) => {
  const opened = await engine.decrypt(message);
  return opened.status === "open" && opened.content.type === "text"
    ? opened.content.text
    : opened;
};

describe("two people", () => {
  it("talk both ways, and the server never sees the text", async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");

    const hello = await send(ana.engine, "ana", "ben", "SECRET lunch at one?");
    await ben.engine.sync();
    expect(await ben.engine.decrypt(hello)).toMatchObject({
      status: "open",
      content: { type: "text", text: "SECRET lunch at one?" },
      senderKnown: true,
    });
    // The sender can read their own message back
    expect(await textOf(ana.engine, hello)).toBe("SECRET lunch at one?");

    const reply = await send(ben.engine, "ben", "ana", "SECRET yes");
    await ana.engine.sync();
    expect(await textOf(ana.engine, reply)).toBe("SECRET yes");

    const all = server.seen.join("\n") + hello.ciphertext + reply.ciphertext;
    expect(all).not.toContain("SECRET");
    for (const phrase of [ana.phrase, ben.phrase]) expect(all).not.toContain(phrase);
  });

  it("every device of both people can read, including the sender's other one", async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");
    const anaPhone = await addDevice(ana);
    const benPhone = await addDevice(ben);

    const message = await send(ana.engine, "ana", "ben", "to everyone");
    for (const engine of [anaPhone, ben.engine, benPhone]) {
      await engine.sync();
      expect(await engine.decrypt(message)).toMatchObject({ status: "open", senderKnown: true });
    }
  });

  it("reads messages that arrive out of order, and before their key", async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");
    const messages = [];
    for (const text of ["one", "two", "three", "four"]) {
      messages.push(await send(ana.engine, "ana", "ben", text));
    }
    // The message overtook its key
    expect(await ben.engine.decrypt(messages[3])).toEqual({ status: "waiting" });
    let told = 0;
    ben.engine.onKeys = () => told++;
    await ben.engine.sync();
    expect(told).toBeGreaterThan(0);
    // "two" never arrives; the others open in any order
    expect(await textOf(ben.engine, messages[3])).toBe("four");
    expect(await textOf(ben.engine, messages[0])).toBe("one");
    expect(await textOf(ben.engine, messages[2])).toBe("three");
  });

  it("reads a second conversation key when the first one was delivered twice", async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");
    const message = await send(ana.engine, "ana", "ben", "once");
    server.deliver = (events) => [...events, ...events].reverse();
    await ben.engine.sync();
    server.deliver = (events) => events;
    expect(await textOf(ben.engine, message)).toBe("once");
  });

  it("refuses to send to someone with no device", async () => {
    const ana = await newPerson("ana");
    server.account("nobody");
    await expect(send(ana.engine, "ana", "nobody", "hi")).rejects.toMatchObject({
      reason: "no-device",
    });
  });
});

describe("a server that lies", () => {
  it("can't pass one message off as another, change it, or change its commitment", async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");
    const yes = await send(ana.engine, "ana", "ben", "yes");
    const no = await send(ana.engine, "ana", "ben", "no");
    await ben.engine.sync();

    // The other message's ciphertext under this message's id
    expect(await ben.engine.decrypt({ ...yes, ciphertext: no.ciphertext })).toMatchObject({
      status: "failed",
    });
    expect(await textOf(ben.engine, yes)).toBe("yes");
    // The same ciphertext shown a second time
    expect(await ben.engine.decrypt({ ...yes, id: "replayed" })).toMatchObject({ status: "failed" });
    // A commitment that doesn't match what was said
    expect(await ben.engine.decrypt({ ...no, commitment: yes.commitment })).toEqual({
      status: "failed",
      reason: "tampered",
    });
    // Someone else's name on it
    expect(await ben.engine.decrypt({ ...no, senderId: "ben" })).toMatchObject({ status: "failed" });
    const broken = JSON.parse(no.ciphertext);
    broken.ciphertext = `${broken.ciphertext.slice(0, -8)}AAAAAAAA`;
    expect(
      await ben.engine.decrypt({ ...no, id: "x", ciphertext: JSON.stringify(broken) }),
    ).toMatchObject({ status: "failed" });
  });

  it("can't add a device of its own to someone's account", async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");
    // Mallory's device, listed by the server as Ben's but not signed by Ben
    const planted = await device("ben");
    await (planted as unknown as { flush(): Promise<void> }).flush(); // Uploads its keys
    expect(server.account("ben").devices.has(planted.deviceId)).toBe(true);

    const message = await send(ana.engine, "ana", "ben", "for Ben only");
    await planted.sync();
    expect(await planted.decrypt(message)).toEqual({ status: "waiting" });
    await ben.engine.sync();
    expect(await textOf(ben.engine, message)).toBe("for Ben only");
  });
});

describe("when someone's keys change", () => {
  // Safety numbers take thousands of hash rounds: slow when every other test runs too
  it("says so, and stops sending if they had been verified", { timeout: 20_000 }, async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");
    await send(ana.engine, "ana", "ben", "before");

    const before = await ana.engine.safety("ben");
    expect(before).toMatchObject({ verified: false, changed: false, blocked: false });
    expect(before.number).toMatch(/^\d{60}$/);
    // Both people see the same number
    await ben.engine.sync();
    expect((await ben.engine.safety("ana")).number).toBe(before.number);

    await ana.engine.verifyPeer("ben");
    expect(await ana.engine.safety("ben")).toMatchObject({ verified: true });

    // Ben starts over with a new identity
    const changed: string[] = [];
    ana.engine.onIdentity = (id) => changed.push(id);
    const again = await device("ben");
    await again.setup(await recoveryKeys(newPhrase(), "ben"), true);
    await ana.engine.sync();
    expect(changed).toContain("ben");
    const after = await ana.engine.safety("ben");
    expect(after).toMatchObject({ verified: false, blocked: true });
    expect(after.number).not.toBe(before.number);
    await expect(send(ana.engine, "ana", "ben", "still you?")).rejects.toMatchObject({
      reason: "changed",
    });

    await ana.engine.acceptPeer("ben");
    expect(await ana.engine.safety("ben")).toMatchObject({ changed: false, blocked: false });
    const message = await send(ana.engine, "ana", "ben", "hello again");
    await again.sync();
    expect(await textOf(again, message)).toBe("hello again");
  });

  it("only warns when they were never verified", async () => {
    const ana = await newPerson("ana");
    await newPerson("ben");
    await send(ana.engine, "ana", "ben", "before");
    const again = await device("ben");
    await again.setup(await recoveryKeys(newPhrase(), "ben"), true);
    await ana.engine.sync();
    expect(await ana.engine.safety("ben")).toMatchObject({ changed: true, blocked: false });
    const message = await send(ana.engine, "ana", "ben", "goes through");
    await again.sync();
    expect(await textOf(again, message)).toBe("goes through");
  });
});

describe("the recovery phrase", () => {
  it("brings old messages to a new device, and a wrong one doesn't", async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");
    const old = await send(ana.engine, "ana", "ben", "from last year");
    await ben.engine.sync();
    await ben.engine.backUp();

    const wrong = await device("ben");
    const account = await server.transport("ben", "x").account(null);
    expect(await wrong.unlock(await recoveryKeys(newPhrase(), "ben"), account)).toBe(false);

    // Only the backup has the key: nothing reached the spare device
    for (const d of server.account("ben").devices.values()) d.inbox = [];
    const phone = await addDevice(ben);
    expect(await phone.decrypt(old)).toMatchObject({
      status: "open",
      content: { text: "from last year" },
      senderKnown: false, // A backup can't prove who sent it
    });
  });

  it("collects messages sent while no device was signed in", async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");
    server.account("ben").devices.delete(ben.engine.deviceId);
    server.changes.push("ben");
    await ana.engine.sync();
    const missed = await send(ana.engine, "ana", "ben", "are you there?");

    const back = await addDevice(ben);
    expect(await textOf(back, missed)).toBe("are you there?");
  });

  it("can be changed: the old one stops working and history stays", async () => {
    const ana = await newPerson("ana");
    const ben = await newPerson("ben");
    const old = await send(ana.engine, "ana", "ben", "keep me");
    await ben.engine.sync();
    await ben.engine.backUp();

    const phrase = newPhrase();
    await ben.engine.changeRecovery(await recoveryKeys(phrase, "ben"));
    const stale = await device("ben");
    const account = await server.transport("ben", "x").account(null);
    expect(await stale.unlock(await recoveryKeys(ben.phrase, "ben"), account)).toBe(false);
    const phone = await addDevice({ userId: "ben", phrase });
    expect(await textOf(phone, old)).toBe("keep me");
    expect(await phone.holdsIdentity(account.masterKey)).toBe(true);
  });
});

describe("photos and numbers", () => {
  it("encrypts a file with its own key, and notices a change to it", async () => {
    const ana = await newPerson("ana");
    const photo = new Uint8Array(5000).map((_, i) => i % 251);
    const { data, info } = ana.engine.encryptFile(photo);
    expect(Buffer.from(data).includes(Buffer.from(photo.subarray(0, 32)))).toBe(false);
    expect([...(await decryptFile(data, info))]).toEqual([...photo]);
    data[100] ^= 1;
    await expect(decryptFile(data, info)).rejects.toBeTruthy();
  });

  it("makes a stable safety number that doesn't depend on who asks", { timeout: 20_000 }, async () => {
    const a = { id: "a", key: "KEY1" };
    const b = { id: "b", key: "KEY2" };
    const number = await safetyNumber(a, b);
    expect(number).toBe(await safetyNumber(b, a));
    expect(number).toBe(await safetyNumber(a, b));
    expect(number).not.toBe(await safetyNumber(a, { id: "b", key: "KEY3" }));
  });
});
