import request from "supertest";
import app from "../../app.ts";
import type { ChatDTO, MessageDTO } from "../../types/index.ts";
import type { SignedRoster } from "../../validations/roster.validation.ts";
import type { TestUser } from "./auth.ts";
import { authHeader } from "./chat.ts";

/*
 * The web app's own encryption code (client/lib/e2ee), talking to this API. Loaded by a
 * path the type checker doesn't follow: it belongs to the other package. The interfaces
 * below are the part of it these tests use.
 */
export interface GroupRef {
  chatId: string;
  members: string[];
  admins: string[];
  invited: string[];
  epoch: number;
  profile: ChatDTO["profile"];
}

export interface Engine {
  deviceId: string;
  groups: {
    view(ref: GroupRef): Promise<{
      status: string;
      profile: { name: string; photo: { info: string } | null } | null;
      unconfirmed: { id: string; reason: string }[];
      gone: string[];
      canSign: boolean;
    }>;
    sign(ref: GroupRef, change: object): Promise<SignedRoster>;
    encrypt(
      ref: GroupRef,
      clientId: string,
      content: unknown,
    ): Promise<{ ciphertext: string; commitment: string; epoch: number }>;
    openProfile(chatId: string, profile: unknown): Promise<{ name: string } | null>;
  };
  setup(keys: unknown, replace?: boolean): Promise<void>;
  unlock(keys: unknown, account: unknown): Promise<boolean>;
  sync(): Promise<void>;
  backUp(): Promise<void>;
  encrypt(
    chatId: string,
    peerId: string,
    clientId: string,
    content: unknown,
  ): Promise<{ ciphertext: string; commitment: string }>;
  decrypt(message: unknown): Promise<{
    status: string;
    content?: { type: string; text?: string; photo?: { info: string; mime: string } };
    proof?: { payload: string; key: string };
  }>;
  encryptFile(data: Uint8Array): { data: Uint8Array; info: string };
  safety(peerId: string): Promise<{ number: string | null; blocked: boolean; changed: boolean }>;
  close(): void;
}

const client = (file: string): Promise<Record<string, never>> =>
  import(/* @vite-ignore */ new URL(`../../../client/lib/e2ee/${file}.ts`, import.meta.url).href);

const caller =
  (user: Pick<TestUser, "accessToken">) =>
  async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const verb = method.toLowerCase() as "get" | "post" | "put" | "delete";
    const res = await request(app)
      [verb](`/api${path}`)
      .set(authHeader(user))
      .send(body as object);
    if (res.status >= 400) {
      throw Object.assign(new Error(`${method} ${path}: ${res.status} ${res.text}`), {
        status: res.status,
      });
    }
    return res.body.data;
  };

export interface CryptoUser {
  user: TestUser;
  phrase: string;
  engine: Engine;
}

const openEngine = async (user: Pick<TestUser, "_id" | "accessToken">) => {
  const { E2eeEngine, newDeviceId } = (await client("engine")) as unknown as {
    E2eeEngine: { open(options: unknown): Promise<Engine> };
    newDeviceId: () => string;
  };
  const { httpTransport } = (await client("httpTransport")) as unknown as {
    httpTransport: (call: unknown) => {
      account(id: string | null): Promise<unknown>;
    };
  };
  const transport = httpTransport(caller(user));
  const engine = await E2eeEngine.open({ userId: user._id, deviceId: newDeviceId(), transport });
  return { engine, transport };
};

const recovery = async () =>
  (await client("recovery")) as unknown as {
    newPhrase: () => string;
    recoveryKeys: (phrase: string, userId: string) => Promise<unknown>;
  };

/** Sets up encrypted chats for a user, as Settings does. */
export const setUpEncryption = async (user: TestUser, replace = false): Promise<CryptoUser> => {
  const { newPhrase, recoveryKeys } = await recovery();
  const phrase = newPhrase();
  const { engine } = await openEngine(user);
  await engine.setup(await recoveryKeys(phrase, user._id), replace);
  await engine.sync();
  return { user, phrase, engine };
};

/** Adds the browser of another sign-in, with the recovery phrase. */
export const unlockEncryption = async (
  user: Pick<TestUser, "_id" | "accessToken">,
  phrase: string,
): Promise<Engine> => {
  const { recoveryKeys } = await recovery();
  const { engine, transport } = await openEngine(user);
  const ok = await engine.unlock(
    await recoveryKeys(phrase, user._id),
    await transport.account(null),
  );
  if (!ok) throw new Error("wrong phrase");
  await engine.sync();
  return engine;
};

let n = 0;
export const newClientId = () => `client-${Date.now()}-${++n}`;

export const sealed = (
  dto: Pick<MessageDTO, "_id" | "chat" | "sender" | "clientId" | "encrypted">,
) => ({
  id: dto._id,
  chatId: dto.chat,
  senderId: dto.sender._id,
  clientId: dto.clientId,
  ciphertext: dto.encrypted?.ciphertext,
  commitment: dto.encrypted?.commitment,
});

/** Encrypts and sends a text through the API. */
export const sendEncrypted = async (
  from: CryptoUser,
  to: Pick<TestUser, "_id">,
  chatId: string,
  text: string,
  replyTo?: string,
): Promise<MessageDTO> => {
  const clientId = newClientId();
  const encrypted = await from.engine.encrypt(chatId, to._id, clientId, { type: "text", text });
  const res = await request(app)
    .post(`/api/chats/${chatId}/messages`)
    .set(authHeader(from.user))
    .send({ encrypted, clientId, ...(replyTo && { replyTo }) });
  if (res.status !== 201) throw new Error(`send failed: ${res.status} ${res.text}`);
  return res.body.data;
};

/** A group as its app would hand it to the engine */
export const refOf = (chat: ChatDTO): GroupRef => ({
  chatId: chat._id,
  members: chat.members.map((m) => m._id),
  admins: chat.admins,
  invited: (chat.invited ?? []).map((p) => p._id),
  epoch: chat.epoch ?? 0,
  profile: chat.profile ?? null,
});

export const textOf = async (engine: Engine, dto: MessageDTO): Promise<string | undefined> =>
  (await engine.decrypt(sealed(dto))).content?.text;
