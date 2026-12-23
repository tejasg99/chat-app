import api from "@/lib/axios";
import { UPLOAD_TIMEOUT_MS } from "@/lib/config";
import { apiErrorMessage } from "@/lib/errors";
import { useEncryptionStore } from "@/stores/encryptionStore";
import type { Opened, SealedMessage } from "@/lib/e2ee/engine";
import type { GroupRef } from "@/lib/e2ee/groups";
import type { PhotoInfo, Proof, Readable as Content } from "@/lib/e2ee/payload";
import type { Actions, EncryptionService } from "@/lib/e2ee/service";
import type { ApiResponse, IChat, IEncryptedBody, IMessage, IReplyTo } from "@/types";

/*
 * Encrypted chats, as the rest of the app uses them. The code that does it
 * (lib/e2ee, docs/encryption.md) loads only for people who are signed in, and its
 * 5 MB library only for those who set encrypted chats up.
 */

let service: Promise<EncryptionService | null> | null = null;

async function open(userId: string): Promise<EncryptionService | null> {
  const store = useEncryptionStore.getState;
  const [{ EncryptionService: Service, encryptionSupported }, { httpTransport }] =
    await Promise.all([import("@/lib/e2ee/service"), import("@/lib/e2ee/httpTransport")]);
  if (!encryptionSupported()) {
    store().setState({ status: "unsupported", needsPhrase: false });
    return null;
  }
  return new Service({
    userId,
    transport: httpTransport(async (method, url, data) => {
      const { data: answer } = await api.request<ApiResponse<unknown>>({
        method,
        url,
        data,
        timeout: UPLOAD_TIMEOUT_MS,
      });
      return answer.data;
    }),
    onState: (state) => store().setState(state),
    onChange: () => store().bump(),
    describe: (error) => ({
      message: apiErrorMessage(error, "Encryption failed. Try again"),
      code: (error as { response?: { data?: { data?: { errors?: string[] } } } })?.response?.data
        ?.data?.errors?.[0],
    }),
  });
}

/** Starts encryption for the signed-in user. Returns how to stop it again. */
export function startEncryption(userId: string): () => void {
  const mine = open(userId);
  service = mine;
  mine.catch(() =>
    useEncryptionStore.getState().setState({ status: "error", needsPhrase: false }),
  );
  return () => {
    if (service === mine) {
      service = null;
      useEncryptionStore.getState().reset();
    }
    void mine.then((s) => s?.stop()).catch(() => {});
  };
}

/** The server has something for this device, or the connection is back. */
export function pokeEncryption(): void {
  void service?.then((s) => s?.poke()).catch(() => {});
}

/** Asks the engine, in this tab or the one that runs it. Rejects with an EncryptionError. */
export async function encryption<M extends keyof Actions>(
  method: M,
  ...args: Parameters<Actions[M]>
): Promise<ReturnType<Actions[M]>> {
  const running = await service?.catch(() => null);
  if (!running) throw new Error("This browser can't use encrypted chats");
  return running.call(method, ...args);
}

/** Before signing out: saves the last keys to the backup. Never holds signing out up for long. */
export async function finishBackup(): Promise<void> {
  if (useEncryptionStore.getState().status !== "ready") return;
  await Promise.race([
    encryption("backUp").catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
}

/** After signing out on purpose: this browser forgets its keys. */
export async function forgetEncryption(userId: string): Promise<void> {
  const [running, { forgetDevice, forgetGroupNotes }] = await Promise.all([
    service?.catch(() => null),
    import("@/lib/e2ee/vault"),
  ]);
  await running?.stop();
  forgetGroupNotes(userId);
  await forgetDevice(userId);
}

// ─── Which chats are encrypted ────────────────────────────────────────────────

const pinsKey = (userId: string) => `chat2vent:encrypted-chats:${userId}`;

function pins(userId: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(pinsKey(userId)) ?? "{}");
  } catch {
    return {};
  }
}

/** In place of a person's id: who's in a group changes, and has its own checks (e2ee/groups.ts) */
const GROUP = "group";

export const isEncryptedGroup = (chat: Pick<IChat, "type" | "encryptedAt">): boolean =>
  chat.type === "group" && !!chat.encryptedAt;

/** An encrypted group as the server describes it, for the engine to check. */
export const groupRef = (chat: IChat): GroupRef => ({
  chatId: chat._id,
  members: chat.members.map((m) => m._id),
  admins: chat.admins,
  invited: (chat.invited ?? []).map((p) => p._id),
  epoch: chat.epoch ?? 0,
  profile: chat.profile ?? null,
});

const encryptedWith = (chat: IChat, userId: string): string | undefined => {
  if (!chat.encryptedAt) return undefined;
  return chat.type === "group" ? GROUP : chat.members.find((m) => m._id !== userId)?._id;
};

/** Remembers that a chat is encrypted and with whom, so the server can't take it back. */
export function pinChats(chats: IChat[] | undefined, userId: string): void {
  const known = pins(userId);
  const next = { ...known };
  for (const chat of chats ?? []) {
    const peer = encryptedWith(chat, userId);
    if (peer && !next[chat._id]) next[chat._id] = peer;
  }
  if (Object.keys(next).length === Object.keys(known).length) return;
  try {
    localStorage.setItem(pinsKey(userId), JSON.stringify(next));
  } catch {
    // Storage blocked: the chat's own mark still counts
  }
}

/**
 * Who to encrypt for in this chat, or null when it isn't encrypted. Throws rather than
 * let a chat that was encrypted go back to readable messages, or to someone else.
 */
export function encryptFor(
  chatId: string,
  chat: IChat | undefined,
  userId: string,
): string | GroupRef | null {
  const pinned = pins(userId)[chatId];
  const peer = chat && encryptedWith(chat, userId);
  if (!chat && !pinned) return null;
  if (!chat) throw new Error("This chat hasn't loaded yet. Try again");
  if (pinned && peer !== pinned) {
    throw new Error("This chat was encrypted, but the server no longer says so. Nothing was sent");
  }
  return peer === GROUP ? groupRef(chat) : (peer ?? null);
}

/** Encrypts a message for whoever `encryptFor` named. Groups add which member list it's for. */
export const encryptMessage = (
  chatId: string,
  to: string | GroupRef,
  clientId: string,
  content: Content,
): Promise<IEncryptedBody & { epoch?: number }> =>
  typeof to === "string"
    ? encryption("encrypt", chatId, to, clientId, content)
    : encryption("encryptGroup", to, clientId, content);

// ─── Reading messages ─────────────────────────────────────────────────────────

/** A message ready to show: encrypted ones that opened look like any other text or photo */
export type Readable<T> = T & {
  /** It's encrypted and can't be shown (yet) */
  unreadable?: "waiting" | "locked" | "failed";
  /** Opens the encrypted photo at `content` */
  photoKey?: PhotoInfo;
  /** The keys can't prove who sent it: from the backup, or an unknown device */
  senderUnknown?: boolean;
};

type Encrypted = IMessage | (IReplyTo & { chat: string });

export const sealedFrom = (message: Encrypted): SealedMessage | null => {
  const { encrypted, sender } = message;
  const clientId =
    encrypted && "clientId" in encrypted ? encrypted.clientId : (message as IMessage).clientId;
  if (!encrypted || !clientId) return null;
  return {
    id: message._id,
    chatId: message.chat,
    senderId: sender._id,
    clientId,
    ciphertext: encrypted.ciphertext,
    commitment: encrypted.commitment,
  };
};

const inFlight = new Map<string, Promise<Opened>>();

/** Opens a message, or says why it can't. Remembers the answer until new keys arrive. */
export async function openSealed(sealed: SealedMessage): Promise<Opened> {
  const { opened, version, remember } = useEncryptionStore.getState();
  const known = opened[sealed.id];
  if (
    known?.ciphertext === sealed.ciphertext &&
    (known.opened.status === "open" || known.version === version)
  ) {
    return known.opened;
  }
  const key = `${sealed.id}|${version}|${sealed.ciphertext}`;
  const running = inFlight.get(key);
  if (running) return running;
  const attempt = encryption("decrypt", sealed)
    .then((result) => {
      // Not after signing out
      if (useEncryptionStore.getState().status === "ready") {
        remember(sealed.id, sealed.ciphertext, version, result);
      }
      return result;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, attempt);
  return attempt;
}

/** The message as it can be shown now, from what's been opened. */
export function readable<T extends Encrypted>(
  message: T,
  { status, opened }: Pick<ReturnType<typeof useEncryptionStore.getState>, "status" | "opened">,
): Readable<T> {
  if (!message.encrypted || message.isDeleted) return message;
  const known = opened[message._id];
  const result = known?.ciphertext === message.encrypted.ciphertext ? known.opened : null;
  if (result?.status === "open") {
    const { content } = result;
    const senderUnknown = !result.senderKnown;
    if (content.type === "text") {
      return { ...message, type: "text", content: content.text, senderUnknown } as Readable<T>;
    }
    const { photo } = content;
    return {
      ...message,
      type: "image",
      content: "file" in message.encrypted ? (message.encrypted.file ?? "") : "",
      image: { width: photo.w, height: photo.h },
      photoKey: photo,
      senderUnknown,
    } as Readable<T>;
  }
  const unreadable =
    result?.status === "failed"
      ? "failed"
      : status === "ready" || status === "starting"
        ? "waiting"
        : "locked";
  return { ...message, unreadable };
}

export const UNREADABLE_TEXT = {
  waiting: "Waiting for this message's key",
  locked: "Encrypted message",
  failed: "This message couldn't be checked, so it isn't shown",
} as const;

/** Opens a message now, waiting a moment for a key that's still on its way. */
export async function readNow(message: IMessage): Promise<Readable<IMessage>> {
  const sealed = sealedFrom(message);
  if (sealed && !message.isDeleted) {
    try {
      const first = await openSealed(sealed);
      if (first.status === "waiting") {
        await encryption("sync");
        await openSealed(sealed);
      }
    } catch {
      // Locked or offline: shown as unreadable
    }
  }
  return readable(message, useEncryptionStore.getState());
}

export interface Reveal extends Proof {
  messageId: string;
}

/** What encrypted messages said, with the proof that lets a moderator check it. */
export async function revealFor(messages: IMessage[]): Promise<Reveal[]> {
  const reveals: Reveal[] = [];
  for (const message of messages) {
    const sealed = sealedFrom(message);
    if (!sealed || message.isDeleted) continue;
    const opened = await openSealed(sealed).catch(() => null);
    if (opened?.status === "open") reveals.push({ messageId: message._id, ...opened.proof });
  }
  return reveals;
}

// ─── The export ───────────────────────────────────────────────────────────────

interface ExportedMessage {
  _id: string;
  chat: string;
  encrypted?: { ciphertext: string; commitment: string; clientId: string; file: string | null };
}

/** Puts readable text in place of the encrypted messages in "Export my data". */
export async function decryptExport<
  T extends { messages?: ExportedMessage[]; chats?: { _id: string; name?: string }[] },
>(
  exported: T,
  userId: string,
  /** Names of encrypted groups, which only this device knows */
  groupNames: Record<string, string> = {},
): Promise<T> {
  const chats = exported.chats?.map((c) =>
    !c.name && groupNames[c._id] ? { ...c, name: groupNames[c._id] } : c,
  );
  const data = chats ? { ...exported, chats } : exported;
  if (!data.messages?.some((m) => m.encrypted)) return data;
  const messages = [];
  for (const message of data.messages) {
    const { encrypted, ...rest } = message;
    if (!encrypted) {
      messages.push(message);
      continue;
    }
    const { file, ...envelope } = encrypted;
    const opened = await encryption("decrypt", {
      id: message._id,
      chatId: message.chat,
      senderId: userId,
      ...envelope,
    }).catch(() => null);
    if (opened?.status !== "open") messages.push(message);
    else if (opened.content.type === "text") messages.push({ ...rest, text: opened.content.text });
    else messages.push({ ...rest, encryptedPhoto: file, photoKey: opened.content.photo });
  }
  return { ...data, messages };
}
