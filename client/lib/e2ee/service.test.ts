// @vitest-environment node
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeCryptoServer } from "@/test/fakeCryptoServer";
import { newPhrase } from "./recovery";
import {
  EncryptionService,
  encryptionSupported,
  type EncryptionState,
} from "./service";
import { loadDevice } from "./vault";

/** The browser side of encryption: storage between visits, several tabs, other devices. */
const CHAT = "665000000000000000000001";
let server: FakeCryptoServer;
const tabs: Tab[] = [];
let person = 0;

interface Tab {
  service: EncryptionService;
  state: () => EncryptionState;
  changes: () => number;
}

function openTab(userId: string, transport = server.transport(userId)): Tab {
  let state: EncryptionState = { status: "starting", needsPhrase: false };
  let changes = 0;
  const service = new EncryptionService({
    userId,
    transport,
    onState: (next) => (state = next),
    onChange: () => changes++,
  });
  const tab = { service, state: () => state, changes: () => changes };
  tabs.push(tab);
  return tab;
}
const status = (tab: Tab, expected: string) =>
  vi.waitFor(() => expect(tab.state().status).toBe(expected), {
    timeout: 5000,
  });

async function newPerson() {
  const userId = `user${++person}`;
  const phrase = newPhrase();
  const tab = openTab(userId);
  await status(tab, "off");
  await tab.service.call("setup", phrase, false);
  expect(tab.state()).toEqual({ status: "ready", needsPhrase: false });
  return { userId, phrase, tab };
}
/** Everything this process stored in "the browser" goes: another computer, or signed out */
const otherComputer = async (userId: string) => {
  const { forgetDevice } = await import("./vault");
  await forgetDevice(userId);
};

let sent = 0;
const send = async (
  from: { userId: string; tab: Tab },
  to: string,
  text: string,
) => {
  const clientId = `client-${++sent}`;
  const envelope = await from.tab.service.call("encrypt", CHAT, to, clientId, {
    type: "text",
    text,
  });
  return {
    id: `m${sent}`,
    chatId: CHAT,
    senderId: from.userId,
    clientId,
    ...envelope,
  };
};
const read = async (tab: Tab, message: Awaited<ReturnType<typeof send>>) => {
  await tab.service.call("sync");
  const opened = await tab.service.call("decrypt", message);
  return opened.status === "open" && opened.content.type === "text"
    ? opened.content.text
    : opened.status;
};

beforeEach(() => {
  server = new FakeCryptoServer();
});
afterEach(async () => {
  await Promise.all(tabs.splice(0).map((t) => t.service.stop()));
});

describe("one browser", () => {
  it("is supported here, or none of this tests anything", () => {
    expect(encryptionSupported()).toBe(true);
  });

  it("opens the same device on the next visit, with its messages", async () => {
    const ana = await newPerson();
    const ben = await newPerson();
    const hello = await send(ana, ben.userId, "hello");
    expect(await read(ben.tab, hello)).toBe("hello");
    const before = await loadDevice(ben.userId);

    await ben.tab.service.stop();
    const again = openTab(ben.userId);
    await status(again, "ready");
    expect((await loadDevice(ben.userId))!.deviceId).toBe(before!.deviceId);
    expect(await read(again, hello)).toBe("hello");
    const next = await send(ana, ben.userId, "still there?");
    expect(await read(again, next)).toBe("still there?");
  });

  it("isn't thrown off by the server's nudges while it's setting up", async () => {
    const transport = server.transport("nudged");
    const tab: Tab = openTab("nudged", {
      ...transport,
      setup: async (body) => {
        const answer = await transport.setup(body);
        tab.service.poke();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return answer;
      },
    });
    await status(tab, "off");
    await tab.service.call("setup", newPhrase(), false);
    await tab.service.call("sync");
    expect(tab.state().status).toBe("ready");
  });

  it("keeps its key wrapped by one that no script can read out", async () => {
    const ana = await newPerson();
    const device = await loadDevice(ana.userId);
    const open = indexedDB.open("chat2vent-e2ee");
    await new Promise((resolve) => (open.onsuccess = resolve));
    const get = open.result
      .transaction("devices")
      .objectStore("devices")
      .get(ana.userId);
    await new Promise((resolve) => (get.onsuccess = resolve));
    open.result.close();
    expect(get.result.wrapKey.extractable).toBe(false);
    await expect(
      crypto.subtle.exportKey("raw", get.result.wrapKey),
    ).rejects.toThrow();
    const { toBase64 } = await import("./bytes");
    expect(JSON.stringify(get.result)).not.toContain(
      toBase64(device!.store.key),
    );
  });

  it("locks itself when the server no longer knows the device, and opens with the phrase", async () => {
    const ana = await newPerson();
    const ben = await newPerson();
    const hello = await send(ana, ben.userId, "hello");
    expect(await read(ben.tab, hello)).toBe("hello");
    await ben.tab.service.call("backUp");

    // Signed out from another device
    const { devices } = server.account(ben.userId);
    for (const [id, d] of devices) if (!d.spare) devices.delete(id);
    ben.tab.service.poke();
    await status(ben.tab, "locked");
    expect(await loadDevice(ben.userId)).toBeNull();
    await expect(ben.tab.service.call("decrypt", hello)).rejects.toMatchObject({
      code: "locked",
    });

    expect(await ben.tab.service.call("unlock", newPhrase())).toBe(false);
    expect(ben.tab.state().status).toBe("locked");
    expect(await ben.tab.service.call("unlock", ben.phrase)).toBe(true);
    expect(await read(ben.tab, hello)).toBe("hello");
  });

  it("tries again after the server couldn't be reached", async () => {
    const ana = await newPerson();
    await ana.tab.service.stop();
    server.offline = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const again = openTab(ana.userId);
    await status(again, "error");
    warn.mockRestore();
    // Being offline mustn't cost anyone their keys
    expect(await loadDevice(ana.userId)).not.toBeNull();
    server.offline = false;
    again.service.poke();
    await status(again, "ready");
  });
});

describe("several tabs", () => {
  it("share one engine, and another takes over when the first closes", async () => {
    const ana = await newPerson();
    const ben = await newPerson();
    const second = openTab(ben.userId);
    await status(second, "ready");
    const hello = await send(ana, ben.userId, "hello");
    expect(await read(second, hello)).toBe("hello");

    // Asked just as the first tab goes away
    const asked = second.service.call("decrypt", hello);
    await ben.tab.service.stop();
    expect(await asked).toMatchObject({ status: "open" });
    const next = await send(ana, ben.userId, "and now?");
    expect(await read(second, next)).toBe("and now?");
  });

  it("hear about set-up and errors in another tab", async () => {
    const ana = await newPerson();
    const second = openTab(ana.userId);
    await status(second, "ready");
    await expect(
      second.service.call("encrypt", CHAT, "nobody", "client-x", {
        type: "text",
        text: "hi",
      }),
    ).rejects.toMatchObject({ name: "EncryptionError", code: "no-device" });
  });
});

describe("a changed phrase", () => {
  it("asks for it on the other devices before they back up again", async () => {
    const ana = await newPerson();
    const ben = await newPerson();
    const phrase = newPhrase();
    // Another device of Ana's changes it
    const { E2eeEngine, newDeviceId } = await import("./engine");
    const { recoveryKeys } = await import("./recovery");
    const id = newDeviceId();
    const transport = server.transport(ana.userId, id);
    const phone = await E2eeEngine.open({
      userId: ana.userId,
      deviceId: id,
      transport,
    });
    const account = await transport.account(null);
    await phone.unlock(await recoveryKeys(ana.phrase, ana.userId), account);
    await phone.changeRecovery(await recoveryKeys(phrase, ana.userId));
    phone.close();

    await ana.tab.service.call("sync");
    await send(ana, ben.userId, "new key");
    await ana.tab.service.call("backUp").catch(() => {});
    expect(ana.tab.state()).toEqual({ status: "ready", needsPhrase: true });
    expect(await ana.tab.service.call("unlock", ana.phrase)).toBe(false);
    expect(await ana.tab.service.call("unlock", phrase)).toBe(true);
    expect(ana.tab.state().needsPhrase).toBe(false);
    await ana.tab.service.call("backUp");

    // And the new phrase opens what this device backed up
    const last = await send(ana, ben.userId, "saved");
    await ana.tab.service.call("backUp");
    await ana.tab.service.stop();
    await otherComputer(ana.userId);
    const elsewhere = openTab(ana.userId);
    await status(elsewhere, "locked");
    expect(await elsewhere.service.call("unlock", phrase)).toBe(true);
    expect(await read(elsewhere, last)).toBe("saved");
  });
});

describe("starting over", () => {
  it("keeps the old device until the new one is in place", async () => {
    const ana = await newPerson();
    const before = (await loadDevice(ana.userId))!.deviceId;
    const transport = server.transport(ana.userId);
    const failing = {
      ...transport,
      setup: () =>
        Promise.reject(
          Object.assign(new Error("x"), { response: { status: 403 } }),
        ),
    };
    await ana.tab.service.stop();
    const tab = openTab(ana.userId, failing);
    await status(tab, "ready");
    await expect(
      tab.service.call("setup", newPhrase(), true),
    ).rejects.toThrow();
    expect(tab.state().status).toBe("ready");
    expect((await loadDevice(ana.userId))!.deviceId).toBe(before);

    await tab.service.stop();
    const again = openTab(ana.userId);
    await status(again, "ready");
    await again.service.call("setup", newPhrase(), true);
    expect((await loadDevice(ana.userId))!.deviceId).not.toBe(before);
    const stores = (await indexedDB.databases()).map((d) => d.name);
    expect(stores.some((name) => name?.includes(before))).toBe(false);
  });
});
