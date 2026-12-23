// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeCryptoServer } from "@/test/fakeCryptoServer";
import { E2eeEngine, newDeviceId, type SealedMessage } from "./engine";
import type { GroupChange, GroupRef, SignedRoster } from "./groups";
import { newPhrase, recoveryKeys } from "./recovery";
import type { Roster } from "./roster";

/** Encrypted groups through the real library: who can read what, whatever the server claims. */
const CHAT = "665000000000000000000009";
const uid = (n: number) => `66500000000000000000${String(n).padStart(4, "0")}`;
const [ANA, BEN, CLEO, DEV, MAL] = [101, 102, 103, 104, 199].map(uid);

let server: FakeCryptoServer;
let engines: E2eeEngine[];
/** The group as the server describes it. Tests change it to be a lying server. */
let group: { members: string[]; admins: string[]; invited: string[]; profile: GroupRef["profile"] };
let n = 0;

beforeEach(() => {
  server = new FakeCryptoServer();
  engines = [];
  group = { members: [ANA, BEN, CLEO], admins: [ANA], invited: [], profile: null };
});
afterEach(() => engines.splice(0).forEach((e) => e.close()));

interface Person {
  id: string;
  phrase: string;
  engine: E2eeEngine;
}

async function device(userId: string, notes = new Map<string, string>()): Promise<E2eeEngine> {
  const deviceId = newDeviceId();
  const engine = await E2eeEngine.open({
    userId,
    deviceId,
    transport: server.transport(userId, deviceId),
    notes: {
      read: (id) => notes.get(id) ?? null,
      write: (id, value) => void (value ? notes.set(id, value) : notes.delete(id)),
    },
  });
  engines.push(engine);
  return engine;
}

async function person(id: string, replace = false): Promise<Person> {
  const phrase = newPhrase();
  const engine = await device(id);
  await engine.setup(await recoveryKeys(phrase, id), replace);
  await engine.sync();
  return { id, phrase, engine };
}

async function addDevice({ id, phrase }: Person): Promise<E2eeEngine> {
  const engine = await device(id);
  const account = await server.transport(id, engine.deviceId).account(null);
  expect(await engine.unlock(await recoveryKeys(phrase, id), account)).toBe(true);
  await engine.sync();
  return engine;
}

const ref = (): GroupRef => ({
  chatId: CHAT,
  ...structuredClone(group),
  epoch: server.rosters.get(CHAT)?.length ?? 0,
});

/** What the server does with a signed change. */
function commit(signed: SignedRoster): void {
  server.commit(CHAT, signed);
  const { by } = JSON.parse(signed.body) as Roster;
  if (signed.profile) group.profile = { ciphertext: signed.profile, by };
}

async function change(by: E2eeEngine, what: GroupChange): Promise<void> {
  commit(await by.groups.sign(ref(), what));
  const { add = [], remove = [], promote, demote } = what;
  group.members = [...new Set([...group.members, ...add])].filter((id) => !remove.includes(id));
  group.admins = [...new Set([...group.admins, ...(promote ? [promote] : [])])].filter(
    (id) => id !== demote && !remove.includes(id),
  );
}

async function send(from: E2eeEngine, fromId: string, text: string): Promise<SealedMessage> {
  const clientId = `client-${++n}`;
  const { ciphertext, commitment } = await from.groups.encrypt(ref(), clientId, {
    type: "text",
    text,
  });
  return { id: `m${n}`, chatId: CHAT, senderId: fromId, clientId, ciphertext, commitment };
}

const read = async (engine: E2eeEngine, message: SealedMessage) => {
  await engine.sync();
  const opened = await engine.decrypt(message);
  return opened.status === "open" && opened.content.type === "text"
    ? opened.content.text
    : opened.status;
};
const sessionOf = (m: SealedMessage) => JSON.parse(m.ciphertext).session_id as string;

/** Ana's group with Ben and Cleo in it, named "SECRET club" */
async function start() {
  const [ana, ben, cleo] = await Promise.all([person(ANA), person(BEN), person(CLEO)]);
  await change(ana.engine, {
    add: [BEN, CLEO],
    profile: { name: "SECRET club", photo: null },
  });
  return { ana, ben, cleo };
}

describe("a group", () => {
  it("can be read by everyone in it on every device, and not by the server", async () => {
    const { ana, ben, cleo } = await start();
    const benPhone = await addDevice(ben);
    await ana.engine.sync();
    const hello = await send(ana.engine, ANA, "SECRET hello");
    for (const engine of [ben.engine, benPhone, cleo.engine]) {
      await engine.sync();
      expect(await engine.decrypt(hello)).toMatchObject({
        status: "open",
        content: { text: "SECRET hello" },
        senderKnown: true,
      });
    }
    const reply = await send(benPhone, BEN, "SECRET hi");
    for (const engine of [ana.engine, ben.engine, cleo.engine]) {
      expect(await read(engine, reply)).toBe("SECRET hi");
    }
    const view = await cleo.engine.groups.view(ref());
    expect(view).toMatchObject({
      status: "ok",
      profile: { name: "SECRET club" },
      unconfirmed: [],
      canSign: false,
    });
    const all = server.seen.join("\n") + hello.ciphertext + reply.ciphertext;
    expect(all + group.profile!.ciphertext).not.toContain("SECRET");
  });

  it("can't be written to before its member list is signed", async () => {
    const ana = await person(ANA);
    await Promise.all([person(BEN), person(CLEO)]);
    expect(await ana.engine.groups.view(ref())).toMatchObject({ status: "missing", canSign: true });
    await expect(send(ana.engine, ANA, "too soon")).rejects.toMatchObject({ code: "missing" });
  });

  it("someone who joins reads only what comes after", async () => {
    const { ana, ben } = await start();
    const dev = await person(DEV);
    const before = await send(ana.engine, ANA, "before Dev");
    await change(ana.engine, { add: [DEV] });
    const after = await send(ana.engine, ANA, "after Dev");
    const fromBen = await send(ben.engine, BEN, "from Ben, after");

    expect(sessionOf(after)).not.toBe(sessionOf(before));
    expect(await read(dev.engine, before)).toBe("waiting");
    expect(await read(dev.engine, after)).toBe("after Dev");
    expect(await read(dev.engine, fromBen)).toBe("from Ben, after");
    expect((await dev.engine.groups.view(ref())).profile?.name).toBe("SECRET club");
  });

  it("someone who's removed or leaves reads nothing after, even if they were offline", async () => {
    const { ana, ben, cleo } = await start();
    const cleoPhone = await addDevice(cleo);
    const before = await send(ben.engine, BEN, "with Cleo");
    await change(ana.engine, { remove: [CLEO] });
    const after = [
      await send(ana.engine, ANA, "without Cleo"),
      await send(ben.engine, BEN, "also without"),
    ];
    for (const engine of [cleo.engine, cleoPhone]) {
      expect(await read(engine, before)).toBe("with Cleo"); // caught up only now
      for (const message of after) expect(await read(engine, message)).toBe("waiting");
    }
    expect(await read(ben.engine, after[0])).toBe("without Cleo");

    // Ben leaves without anyone signing: nobody encrypts to them from then on either way
    group.members = [ANA];
    const alone = await send(ana.engine, ANA, "Ben left");
    expect(await read(ben.engine, alone)).toBe("waiting");
    // ...and Ana's app takes them off the list
    const view = await ana.engine.groups.view(ref());
    expect(view).toMatchObject({ gone: [BEN], canSign: true });
    await change(ana.engine, { remove: view.gone });
    expect((await ana.engine.groups.view(ref())).gone).toEqual([]);
  });

  it("changes keys when someone adds or loses a device, and not otherwise", async () => {
    const { ana, ben } = await start();
    const one = await send(ana.engine, ANA, "one");
    const two = await send(ana.engine, ANA, "two");
    expect(sessionOf(two)).toBe(sessionOf(one));

    const phone = await addDevice(ben);
    await ana.engine.sync();
    const three = await send(ana.engine, ANA, "three");
    expect(sessionOf(three)).not.toBe(sessionOf(two));
    expect(await read(phone, three)).toBe("three");

    await server.transport(BEN, phone.deviceId).removeDevice();
    await ana.engine.sync();
    const four = await send(ana.engine, ANA, "four");
    expect(sessionOf(four)).not.toBe(sessionOf(three));
    expect(await read(ben.engine, four)).toBe("four");
  });

  it("people who are only invited can read its name, but no messages", async () => {
    const { ana } = await start();
    const dev = await person(DEV);
    commit(await ana.engine.groups.sign(ref(), { add: [DEV] }));
    group.invited = [DEV];
    const message = await send(ana.engine, ANA, "not for Dev yet");
    await dev.engine.sync();
    expect(await dev.engine.groups.openProfile(CHAT, group.profile!)).toMatchObject({
      name: "SECRET club",
    });
    expect(await read(dev.engine, message)).toBe("waiting");
    // They accept: no admin has to do anything
    group = { ...group, members: [...group.members, DEV], invited: [] };
    expect(await read(dev.engine, await send(ana.engine, ANA, "welcome"))).toBe("welcome");
  });

  it("a rename reaches everyone, and not someone who left", async () => {
    const { ana, ben, cleo } = await start();
    await change(ana.engine, { remove: [CLEO] });
    await change(ana.engine, { profile: { name: "New name", photo: null } });
    await ben.engine.sync();
    expect((await ben.engine.groups.view(ref())).profile?.name).toBe("New name");
    await cleo.engine.sync();
    expect(await cleo.engine.groups.openProfile(CHAT, group.profile!)).toBeNull();
  });
});

describe("a server that cheats", () => {
  it("adds a listener: nobody encrypts to them until an admin confirms", async () => {
    const { ana, ben } = await start();
    const mal = await person(MAL);
    group.members.push(MAL);
    const message = await send(ben.engine, BEN, "private");
    expect(await read(mal.engine, message)).toBe("waiting");
    for (const { engine } of [ana, ben]) {
      expect((await engine.groups.view(ref())).unconfirmed).toEqual([{ id: MAL, reason: "new" }]);
    }
    // Another change by the admin doesn't let them in by accident
    await change(ana.engine, { profile: { name: "Renamed", photo: null } });
    expect(await read(mal.engine, await send(ana.engine, ANA, "still private"))).toBe("waiting");
    // Only a person who looked can
    await change(ana.engine, { confirm: [MAL] });
    expect(await read(mal.engine, await send(ana.engine, ANA, "welcome"))).toBe("welcome");
  });

  it("makes up a member list: devices notice and stop sending", async () => {
    const { ana, ben } = await start();
    const mal = await person(MAL);
    await ben.engine.groups.view(ref());
    // The server says Mal is the only admin, and Mal's device signs properly
    group = { ...group, members: [...group.members, MAL], admins: [MAL] };
    server.commit(CHAT, await mal.engine.groups.sign(ref(), { confirm: [ANA, BEN, CLEO] }));

    for (const [engine, id] of [[ana.engine, ANA], [ben.engine, BEN]] as const) {
      expect(await engine.groups.view(ref())).toMatchObject({
        status: "unconfirmed",
        signer: MAL,
        canSign: false,
      });
      await expect(send(engine, id, "nope")).rejects.toMatchObject({ code: "unconfirmed" });
    }
  });

  it("goes back to an older member list, or changes one: devices notice", async () => {
    const { ana, ben } = await start();
    await change(ana.engine, { remove: [CLEO] });
    await ben.engine.groups.view(ref());
    const lists = server.rosters.get(CHAT)!;
    server.rosters.set(CHAT, lists.slice(0, 1));
    // An engine that just started knows only what it noted
    const again = await reopened(ben, [["epoch", 2]], lists[1].body);
    expect((await again.groups.view(ref())).status).toBe("unconfirmed");

    const edited = JSON.parse(lists[1].body) as Roster;
    edited.members.push({ id: MAL, key: "A".repeat(43) });
    server.rosters.set(CHAT, [lists[0], { ...lists[1], body: JSON.stringify(edited) }]);
    const once = await reopened(ben, [["epoch", 1]], lists[0].body);
    expect((await once.groups.view(ref())).status).toBe("unconfirmed");
    await expect(send(once, BEN, "nope")).rejects.toMatchObject({ code: "unconfirmed" });

    // Someone who looked at it can go on
    await once.groups.accept(ref());
    expect((await once.groups.view(ref())).status).toBe("ok");
  });

  it("shows another name: it isn't used", async () => {
    const { ana, ben } = await start();
    const old = group.profile;
    await change(ana.engine, { profile: { name: "New name", photo: null } });
    group.profile = old;
    await ben.engine.sync();
    expect((await ben.engine.groups.view(ref())).profile).toBeNull();
  });
});

/** Another device of Ben's that remembers having seen this list */
async function reopened(ben: Person, [[, epoch]]: [[string, number]], body: string) {
  const { hashOf } = await import("./roster");
  const notes = new Map([[CHAT, JSON.stringify({ epoch, hash: await hashOf(body) })]]);
  const engine = await device(ben.id, notes);
  const account = await server.transport(ben.id, engine.deviceId).account(null);
  await engine.unlock(await recoveryKeys(ben.phrase, ben.id), account);
  await engine.sync();
  return engine;
}

describe("admins", () => {
  it("two change the group at once: one goes first, the other signs on top", async () => {
    const { ana, ben } = await start();
    const dev = await person(DEV);
    await change(ana.engine, { promote: BEN });
    const [first, second] = await Promise.all([
      ana.engine.groups.sign(ref(), { remove: [CLEO] }),
      ben.engine.groups.sign(ref(), { add: [DEV] }),
    ]);
    commit(first);
    group.members = [ANA, BEN];
    expect(() => commit(second)).toThrow("roster_changed");
    await change(ben.engine, { add: [DEV] });

    const list = JSON.parse(server.rosters.get(CHAT)!.at(-1)!.body) as Roster;
    expect(list.members.map((m) => m.id).sort()).toEqual([ANA, BEN, DEV]);
    const message = await send(ana.engine, ANA, "all settled");
    expect(await read(dev.engine, message)).toBe("all settled");
    expect((await ana.engine.groups.view(ref())).status).toBe("ok");
  });

  it("someone who isn't one any more can't sign", async () => {
    const { ana, ben, cleo } = await start();
    await change(ana.engine, { promote: BEN });
    await change(ana.engine, { demote: BEN });
    group.admins = [ANA, BEN]; // the server says otherwise
    await expect(ben.engine.groups.sign(ref(), { remove: [CLEO] })).rejects.toMatchObject({
      code: "not-signer",
    });
    expect((await cleo.engine.groups.view(ref())).status).toBe("ok");
  });

  it("the last one leaves and names who takes over", async () => {
    const { ana, ben, cleo } = await start();
    await cleo.engine.groups.view(ref());
    await change(ana.engine, { remove: [ANA], promote: BEN });
    expect(group).toMatchObject({ members: [BEN, CLEO], admins: [BEN] });
    expect(await cleo.engine.groups.view(ref())).toMatchObject({ status: "ok", signer: ANA });
    expect((await ben.engine.groups.view(ref())).canSign).toBe(true);
    await change(ben.engine, { profile: { name: "Ben's now", photo: null } });
    await cleo.engine.sync();
    expect((await cleo.engine.groups.view(ref())).profile?.name).toBe("Ben's now");
  });

  it("the last one disappears: whoever takes over has to be accepted by the others", async () => {
    const { ben, cleo } = await start();
    await cleo.engine.groups.view(ref());
    await ben.engine.groups.view(ref());
    group = { ...group, members: [BEN, CLEO], admins: [BEN] };
    expect((await ben.engine.groups.view(ref())).canSign).toBe(true);
    await change(ben.engine, { remove: [ANA] });
    expect((await ben.engine.groups.view(ref())).status).toBe("ok");
    expect(await cleo.engine.groups.view(ref())).toMatchObject({
      status: "unconfirmed",
      signer: BEN,
    });
    await cleo.engine.groups.accept(ref());
    expect(await read(ben.engine, await send(cleo.engine, CLEO, "fine by me"))).toBe("fine by me");
  });
});

describe("someone who starts over with new keys", () => {
  it("gets nothing until an admin confirms them", async () => {
    const { ana } = await start();
    const ben = await person(BEN, true);
    await ana.engine.sync();
    expect((await ana.engine.groups.view(ref())).unconfirmed).toEqual([
      { id: BEN, reason: "changed" },
    ]);
    expect(await read(ben.engine, await send(ana.engine, ANA, "is that you?"))).toBe("waiting");
    await change(ana.engine, { confirm: [BEN] });
    expect(await read(ben.engine, await send(ana.engine, ANA, "it is"))).toBe("it is");
    expect((await ben.engine.groups.view(ref())).profile?.name).toBe("SECRET club");
  });

  it("stops messages from someone who had verified them", async () => {
    const { ana, cleo } = await start();
    await cleo.engine.groups.view(ref());
    await cleo.engine.verifyPeer(BEN);
    await person(BEN, true);
    await Promise.all([ana.engine.sync(), cleo.engine.sync()]);
    await change(ana.engine, { confirm: [BEN] });
    expect((await cleo.engine.groups.view(ref())).blocked).toEqual([BEN]);
    await expect(send(cleo.engine, CLEO, "hm")).rejects.toMatchObject({ code: "changed" });
    await cleo.engine.acceptPeer(BEN);
    expect((await send(cleo.engine, CLEO, "ok then")).ciphertext).toBeTruthy();
  });
});

it("holds up with 50 members", { timeout: 60_000 }, async () => {
  const ids = Array.from({ length: 50 }, (_, i) => uid(i + 1));
  const people = await Promise.all(ids.map((id) => person(id)));
  const [first] = people;
  group = { members: ids, admins: [ids[0]], invited: [], profile: null };
  await change(first.engine, { add: ids.slice(1), profile: { name: "Everyone", photo: null } });

  const started = performance.now();
  const message = await send(first.engine, ids[0], "to all fifty");
  const firstMs = performance.now() - started;
  await send(first.engine, ids[0], "and again");
  for (const { engine } of people.slice(1)) expect(await read(engine, message)).toBe("to all fifty");
  expect(firstMs).toBeLessThan(10_000);

  await change(first.engine, { remove: [ids[49]] });
  const after = await send(first.engine, ids[0], "forty-nine now");
  expect(await read(people[49].engine, after)).toBe("waiting");
  expect(await read(people[48].engine, after)).toBe("forty-nine now");
});
