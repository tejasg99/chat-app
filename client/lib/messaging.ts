import api from "@/lib/axios";
import { UPLOAD_TIMEOUT_MS } from "@/lib/config";
import { getSocket } from "@/lib/socket";
import { queryClient } from "@/lib/queryClient";
import { chatCache, chatKeys, clearUnread } from "@/lib/chatCache";
import { encryptFor, encryptMessage } from "@/lib/encryption";
import { refetchChat } from "@/lib/groups";
import { hasErrorCode } from "@/lib/errors";
import { refetchLatest } from "@/lib/liveQuery";
import { useAuthStore } from "@/stores/authStore";
import { useChatStore } from "@/stores/chatStore";
import { useOutboxStore } from "@/stores/outboxStore";
import { toast } from "sonner";
import type {
  ApiResponse,
  IEncryptedBody,
  IMessage,
  IOutgoingMessage,
  IReplyTo,
  MessageAck,
} from "@/types";

/*
 * Reliable sending.
 *
 * 1. The message gets a clientId and shows at once as "sending" (outbox).
 * 2. It goes to the server with that clientId. The server's ack (or the
 *    `message:new` broadcast, whichever comes first) carries the saved copy,
 *    which replaces the pending one.
 * 3. No answer in time, or an error: it shows "Not sent · Retry". Retrying
 *    reuses the clientId and the server de-duplicates, so a send that did
 *    get through is never stored twice.
 *
 * While the socket is down, socket.io buffers the emit and sends it on
 * reconnect; failed messages are also retried then (see retryFailed).
 */

const SEND_TIMEOUT_MS = 15_000;

/**
 * A random id for a message before the server saves it. Uses getRandomValues,
 * not randomUUID: randomUUID exists only in secure contexts (https, localhost),
 * so it's missing when a phone opens the dev server over http on the LAN.
 */
export const newClientId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `c_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
};

const toReplyTo = (message: IMessage | null): IReplyTo | null =>
  message
    ? {
        _id: message._id,
        content: message.content,
        type: message.type,
        isDeleted: message.isDeleted,
        sender: { _id: message.sender._id, name: message.sender.name },
      }
    : null;

/** Stores the server's copy and retires the pending one. */
export function confirmMessage(message: IMessage): void {
  const userId = useAuthStore.getState().user?._id ?? "";
  const { knownChat } = chatCache(queryClient).addMessage(message, {
    currentUserId: userId,
    viewing: true, // your own message never counts as unread
  });
  // For a request, the server says how many messages are left
  const request = chatCache(queryClient).getChat(message.chat)?.request;
  if (!knownChat || request === "outgoing") refetchLatest(queryClient, chatKeys.list);
  const { clientId } = message;
  if (clientId && useOutboxStore.getState().find(clientId)) {
    // Mark it done now (so a late timeout can't flag it failed), and remove it
    // once the query cache has re-rendered the confirmed copy in its place
    useOutboxStore.getState().update(clientId, { confirmed: true });
    setTimeout(() => useOutboxStore.getState().remove(clientId), 100);
  }
}

const fail = (clientId: string, error: string) => {
  // Already confirmed by the broadcast? Then nothing failed.
  const entry = useOutboxStore.getState().find(clientId);
  if (entry && !entry.confirmed) {
    useOutboxStore.getState().update(clientId, { status: "failed", error });
  }
};

/** Who to encrypt for in this chat; null when it isn't an encrypted one. */
const recipientIn = (chatId: string) =>
  encryptFor(
    chatId,
    chatCache(queryClient).getChat(chatId),
    useAuthStore.getState().user?._id ?? "",
  );

/** Encrypting didn't work, so nothing was sent. Unlike a lost connection, worth explaining. */
const failToEncrypt = (clientId: string, error: unknown) => {
  const reason = (error as Error).message || "Couldn't encrypt the message";
  fail(clientId, reason);
  toast.error(reason, { id: "encryption-failed" });
};

/** Someone joined or left while a message was on its way: it's encrypted again for who's there */
const ROSTER_CHANGED = "roster_changed";
const MAX_TRIES = 4;

const withoutEpoch = ({ epoch, ...encrypted }: IEncryptedBody & { epoch?: number }) => ({
  encrypted,
  ...(epoch !== undefined && { epoch }),
});

async function sealAndSend(entry: IOutgoingMessage, attempt = 1): Promise<void> {
  try {
    if (attempt > 1) await refetchChat(entry.chatId);
    const to = recipientIn(entry.chatId);
    if (!to) return emitText(entry, { content: entry.content }, attempt);
    const sealed = await encryptMessage(entry.chatId, to, entry.clientId, {
      type: "text",
      text: entry.content,
    });
    emitText(entry, withoutEpoch(sealed), attempt);
  } catch (error) {
    failToEncrypt(entry.clientId, error);
  }
}

function emitText(
  entry: IOutgoingMessage,
  body: { content: string } | { encrypted: IEncryptedBody; epoch?: number },
  attempt: number,
): void {
  getSocket()
    .timeout(SEND_TIMEOUT_MS)
    .emit(
      "message:send",
      {
        chatId: entry.chatId,
        ...body,
        clientId: entry.clientId,
        ...(entry.replyTo && { replyTo: entry.replyTo._id }),
      },
      (err, res) => {
        if (err) return fail(entry.clientId, "No connection");
        if (res.ok) confirmMessage(res.message);
        else if (res.code === ROSTER_CHANGED && attempt < MAX_TRIES) {
          void sealAndSend(entry, attempt + 1);
        } else fail(entry.clientId, res.error);
      },
    );
}

/** The upload for a photo: the file itself, or in an encrypted chat its ciphertext */
async function photoForm(entry: IOutgoingMessage, file: File): Promise<[string, FormData]> {
  const form = new FormData();
  const to = recipientIn(entry.chatId);
  if (!to) {
    form.append("image", file);
    return ["image", form];
  }
  const [{ preparePhoto }, { encryptFile }] = await Promise.all([
    import("@/lib/e2ee/photo"),
    import("@/lib/e2ee/engine"),
  ]);
  const { bytes, mime, w, h } = await preparePhoto(file);
  const { data, info } = await encryptFile(bytes);
  const { ciphertext, commitment, epoch } = await encryptMessage(
    entry.chatId,
    to,
    entry.clientId,
    { type: "photo", photo: { info, mime, w, h } },
  );
  // No name or type: they'd say what it is
  form.append("file", new Blob([data], { type: "application/octet-stream" }), "file");
  form.append("ciphertext", ciphertext);
  form.append("commitment", commitment);
  if (epoch !== undefined) form.append("epoch", String(epoch));
  return ["encrypted-photo", form];
}

async function uploadImage(entry: IOutgoingMessage, attempt = 1): Promise<void> {
  if (!entry.file) return fail(entry.clientId, "Image is no longer available");
  let path: string;
  let form: FormData;
  try {
    if (attempt > 1) await refetchChat(entry.chatId);
    [path, form] = await photoForm(entry, entry.file);
  } catch (error) {
    return failToEncrypt(entry.clientId, error);
  }
  form.append("clientId", entry.clientId);
  if (entry.replyTo) form.append("replyTo", entry.replyTo._id);

  try {
    const { data } = await api.post<ApiResponse<IMessage>>(
      `/chats/${entry.chatId}/messages/${path}`,
      form,
      {
        headers: { "Content-Type": "multipart/form-data" },
        timeout: UPLOAD_TIMEOUT_MS,
        onUploadProgress: (e) => {
          if (e.total) {
            useOutboxStore.getState().update(entry.clientId, { progress: e.loaded / e.total });
          }
        },
      },
    );
    if (data.data) confirmMessage(data.data);
  } catch (error) {
    if (hasErrorCode(error, ROSTER_CHANGED) && attempt < MAX_TRIES) {
      return uploadImage(entry, attempt + 1);
    }
    const message =
      (error as { response?: { data?: { message?: string } } })?.response?.data?.message ??
      "Upload failed";
    fail(entry.clientId, message);
  }
}

function dispatch(entry: IOutgoingMessage): void {
  if (entry.type === "image") void uploadImage(entry);
  else void sealAndSend(entry);
}

export function sendText(chatId: string, content: string, replyTo: IMessage | null): void {
  const entry: IOutgoingMessage = {
    clientId: newClientId(),
    chatId,
    type: "text",
    content,
    replyTo: toReplyTo(replyTo),
    createdAt: new Date().toISOString(),
    status: "sending",
  };
  useOutboxStore.getState().add(entry);
  dispatch(entry);
}

/** Reads an image's pixel size so the pending bubble has the right shape. */
const readImageSize = (url: string): Promise<{ width: number; height: number } | null> =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = url;
  });

const MAX_IMAGE_MB = 5;

/** Why this file can't be sent as an image, or null if it can. */
export function imageFileError(file: File): string | null {
  if (!file.type.startsWith("image/")) return "That file isn't an image";
  if (file.size > MAX_IMAGE_MB * 1024 * 1024) return `Photos can be up to ${MAX_IMAGE_MB} MB`;
  return null;
}

export async function sendImage(
  chatId: string,
  file: File,
  replyTo: IMessage | null,
): Promise<void> {
  const previewUrl = URL.createObjectURL(file);
  const entry: IOutgoingMessage = {
    clientId: newClientId(),
    chatId,
    type: "image",
    content: "",
    replyTo: toReplyTo(replyTo),
    createdAt: new Date().toISOString(),
    status: "sending",
    file,
    previewUrl,
    image: await readImageSize(previewUrl),
    progress: 0,
  };
  useOutboxStore.getState().add(entry);
  dispatch(entry);
}

export function retryMessage(clientId: string): void {
  const entry = useOutboxStore.getState().find(clientId);
  if (!entry) return;
  useOutboxStore.getState().update(clientId, { status: "sending", error: undefined, progress: 0 });
  dispatch({ ...entry, status: "sending" });
}

/** After a reconnect: try everything that failed again (safe: sends are idempotent). */
export function retryFailed(): void {
  useOutboxStore
    .getState()
    .all()
    .filter((m) => m.status === "failed")
    .forEach((m) => retryMessage(m.clientId));
}

/**
 * Changes the text of one of your messages. Resolves once the server has it
 * (the bubble updates then, from the ack or the broadcast); rejects with the
 * server's reason.
 */
export async function editMessage(
  message: IMessage,
  content: string,
  attempt = 1,
): Promise<IMessage> {
  if (attempt > 1) await refetchChat(message.chat);
  const to = recipientIn(message.chat);
  const body = to
    ? // The same clientId: it's the same message, saying something else
      withoutEpoch(
        await encryptMessage(message.chat, to, message.clientId ?? "", {
          type: "text",
          text: content,
        }),
      )
    : { content };
  return new Promise((resolve, reject) => {
    getSocket()
      .timeout(SEND_TIMEOUT_MS)
      .emit("message:edit", { messageId: message._id, ...body }, (err: Error | null, res: MessageAck) => {
        if (err) return reject(new Error("No connection. Try again."));
        if (!res.ok && res.code === ROSTER_CHANGED && attempt < MAX_TRIES) {
          return resolve(editMessage(message, content, attempt + 1));
        }
        if (!res.ok) return reject(new Error(res.error));
        chatCache(queryClient).applyEdited(res.message);
        resolve(res.message);
      });
  });
}

export function discardMessage(clientId: string): void {
  useOutboxStore.getState().remove(clientId);
}

/** Tells the server you've seen the chat and clears its badge locally. */
export function markChatRead(chatId: string): void {
  getSocket().emit("message:read", { chatId });
  chatCache(queryClient).setList((list) => clearUnread(list, chatId));
}

/** True when the user can see this chat right now. */
export function isViewingChat(chatId: string): boolean {
  return (
    useChatStore.getState().activeChatId === chatId &&
    typeof document !== "undefined" &&
    document.visibilityState === "visible" &&
    document.hasFocus()
  );
}
