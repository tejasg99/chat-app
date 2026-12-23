import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Opened, SealedMessage } from "@/lib/e2ee/engine";
import type { ServiceOptions } from "@/lib/e2ee/service";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { makeChat, makeMessage, me, grace } from "@/test/fixtures/messages";
import type { IMessage } from "@/types";

// The engine has its own tests (lib/e2ee): here a fake one answers, so these show what
// the app does with the answers
const calls: { method: string; args: unknown[] }[] = [];
let answer: (method: string, args: unknown[]) => unknown = () => undefined;
let options: ServiceOptions;
let supported = true;
vi.mock("@/lib/e2ee/service", () => ({
  encryptionSupported: () => supported,
  EncryptionService: class {
    constructor(given: ServiceOptions) {
      options = given;
    }
    call = async (method: string, ...args: unknown[]) => {
      calls.push({ method, args });
      return answer(method, args);
    };
    poke = () => calls.push({ method: "poke", args: [] });
    stop = async () => void calls.push({ method: "stop", args: [] });
  },
}));
const forgetDevice = vi.fn(async () => {});
const forgetGroupNotes = vi.fn();
vi.mock("@/lib/e2ee/vault", () => ({ forgetDevice, forgetGroupNotes }));

const {
  decryptExport,
  encryptFor,
  finishBackup,
  forgetEncryption,
  openSealed,
  pinChats,
  pokeEncryption,
  readable,
  readNow,
  revealFor,
  sealedFrom,
  startEncryption,
} = await import("./encryption");

const sealed = (n: number, extra: Partial<IMessage> = {}): IMessage =>
  makeMessage({
    _id: `m-${n}`,
    type: "encrypted",
    content: "",
    clientId: `client-${n}`,
    encrypted: { ciphertext: `ciphertext ${n}`, commitment: "c", file: null },
    ...extra,
  });
const text = (value: string, senderKnown = true): Opened => ({
  status: "open",
  content: { type: "text", text: value },
  proof: { payload: `{"text":"${value}"}`, key: "k" },
  senderKnown,
});
const store = useEncryptionStore.getState;

beforeEach(async () => {
  calls.length = 0;
  supported = true;
  answer = (method, [message]) =>
    method === "decrypt" ? text(`opened ${(message as SealedMessage).id}`) : undefined;
  startEncryption(me._id);
  await vi.waitFor(() => expect(options.userId).toBe(me._id));
  store().reset();
  store().setState({ status: "ready", needsPhrase: false });
});

describe("a chat that was encrypted", () => {
  const chat = makeChat({ encryptedAt: "2026-12-01T00:00:00.000Z" });

  it("is encrypted for the other person", () => {
    expect(encryptFor(chat._id, chat, me._id)).toBe(grace._id);
    expect(encryptFor(chat._id, makeChat(), me._id)).toBeNull();
    expect(encryptFor("unknown", undefined, me._id)).toBeNull();
  });

  it("never goes back to readable messages, or to someone else, on the server's word", () => {
    pinChats([chat, makeChat({ _id: "c-2" })], me._id);
    expect(() => encryptFor(chat._id, makeChat(), me._id)).toThrow(/Nothing was sent/);
    const mallory = { _id: "u-mallory", name: "Grace Hopper" };
    const swapped = { ...chat, members: [me, mallory] };
    expect(() => encryptFor(chat._id, swapped, me._id)).toThrow(/Nothing was sent/);
    // The first answer stands
    pinChats([swapped], me._id);
    expect(encryptFor(chat._id, chat, me._id)).toBe(grace._id);
    expect(() => encryptFor(chat._id, undefined, me._id)).toThrow(/hasn't loaded/);
    expect(encryptFor("c-2", makeChat({ _id: "c-2" }), me._id)).toBeNull();
  });
});

describe("reading", () => {
  it("opens a message once, and shows it like any other text", async () => {
    const message = sealed(1);
    expect(readable(message, store())).toMatchObject({ unreadable: "waiting", content: "" });
    await Promise.all([openSealed(sealedFrom(message)!), openSealed(sealedFrom(message)!)]);
    await openSealed(sealedFrom(message)!);
    expect(calls.filter((c) => c.method === "decrypt")).toHaveLength(1);
    expect(readable(message, store())).toMatchObject({ type: "text", content: "opened m-1" });
    expect(readable(message, store()).unreadable).toBeUndefined();
  });

  it("opens it again after an edit, and never shows the old text for the new one", async () => {
    await readNow(sealed(1));
    const edited = sealed(1, {
      encrypted: { ciphertext: "another", commitment: "c", file: null },
    });
    expect(readable(edited, store()).unreadable).toBe("waiting");
    answer = () => text("edited");
    expect((await readNow(edited)).content).toBe("edited");
  });

  it("waits for a key that's on its way, and tries again when keys arrive", async () => {
    let arrived = false;
    answer = (method) => {
      if (method === "sync") {
        arrived = true;
        options.onChange();
      }
      return method === "decrypt" ? (arrived ? text("late") : { status: "waiting" }) : undefined;
    };
    expect((await readNow(sealed(2))).content).toBe("late");
  });

  it("says why a message can't be shown", async () => {
    answer = () => ({ status: "failed", reason: "tampered" });
    expect((await readNow(sealed(3))).unreadable).toBe("failed");
    store().setState({ status: "locked", needsPhrase: false });
    expect(readable(sealed(4), store()).unreadable).toBe("locked");
  });

  it("shows a photo with its key, and marks a sender the keys can't prove", async () => {
    const photo = { info: "{}", mime: "image/webp", w: 40, h: 30 };
    answer = () => ({ ...text(""), content: { type: "photo", photo }, senderKnown: false });
    const message = sealed(5, {
      encrypted: { ciphertext: "x", commitment: "c", file: "/api/photos/5" },
    });
    expect(await readNow(message)).toMatchObject({
      type: "image",
      content: "/api/photos/5",
      image: { width: 40, height: 30 },
      photoKey: photo,
      senderUnknown: true,
    });
  });

  it("leaves ordinary and deleted messages alone", async () => {
    const plain = makeMessage();
    expect(await readNow(plain)).toBe(plain);
    const deleted = sealed(6, { isDeleted: true });
    expect(await readNow(deleted)).toBe(deleted);
    expect(calls).toEqual([]);
  });

  it("forgets what it opened", async () => {
    await readNow(sealed(1));
    await readNow(sealed(2));
    store().forget(["m-1", "not there"]);
    expect(Object.keys(store().opened)).toEqual(["m-2"]);
  });
});

it("a report carries the proof for what this device could open, and nothing else", async () => {
  answer = (_method, [message]) =>
    (message as SealedMessage).id === "m-8" ? { status: "waiting" } : text("said");
  const reveals = await revealFor([
    makeMessage(),
    sealed(7),
    sealed(8),
    sealed(9, { isDeleted: true }),
  ]);
  expect(reveals).toEqual([{ messageId: "m-7", payload: '{"text":"said"}', key: "k" }]);
});

it("the export gets readable text where this device can give it", async () => {
  const encrypted = { ciphertext: "x", commitment: "c", clientId: "client-1", file: null };
  const photo = { info: "{}", mime: "image/webp", w: 1, h: 1 };
  answer = (_method, [message]) => {
    const { id } = message as SealedMessage;
    if (id === "m-3") throw new Error("locked");
    return id === "m-2" ? { ...text(""), content: { type: "photo", photo } } : text("mine");
  };
  const rows = [
    { _id: "m-0", chat: "c-1", text: "plain" },
    { _id: "m-1", chat: "c-1", encrypted },
    { _id: "m-2", chat: "c-1", encrypted: { ...encrypted, file: "/api/photos/2" } },
    { _id: "m-3", chat: "c-1", encrypted },
  ];
  const { messages } = await decryptExport({ messages: rows }, me._id);
  expect(messages).toEqual([
    rows[0],
    { _id: "m-1", chat: "c-1", text: "mine" },
    { _id: "m-2", chat: "c-1", encryptedPhoto: "/api/photos/2", photoKey: photo },
    rows[3],
  ]);
  const untouched = { messages: [rows[0]] };
  expect(await decryptExport(untouched, me._id)).toBe(untouched);
});

describe("starting and stopping", () => {
  it("backs up and then forgets the device when signing out", async () => {
    await finishBackup();
    await forgetEncryption(me._id);
    expect(calls.map((c) => c.method)).toEqual(["backUp", "stop"]);
    expect(forgetDevice).toHaveBeenCalledWith(me._id);
  });

  it("passes nudges on, and says when the browser can't do it", async () => {
    pokeEncryption();
    await vi.waitFor(() => expect(calls.map((c) => c.method)).toContain("poke"));
    supported = false;
    const stop = startEncryption(me._id);
    await vi.waitFor(() => expect(store().status).toBe("unsupported"));
    await expect(openSealed(sealedFrom(sealed(1))!)).rejects.toThrow(/can't use encrypted chats/);
    stop();
    expect(store().status).toBe("starting");
  });
});
