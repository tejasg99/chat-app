import { fromBase64, toBase64, utf8 } from "./bytes";

/**
 * What an encrypted message says, before encryption, and its commitment.
 *
 * The commitment ("message franking") lets a report prove what a message said without
 * the server being able to read it otherwise: the sender encrypts the text together with
 * a random key and gives the server only HMAC-SHA256(key, text). Someone reporting the
 * message reveals the text and the key, and the server checks them against what it stored.
 */
export interface PhotoInfo {
  /** Key and hash that open the uploaded file (kept only inside the encrypted message) */
  info: string;
  mime: string;
  w: number;
  h: number;
}
export type Readable =
  | { type: "text"; text: string }
  | { type: "photo"; photo: PhotoInfo };

/** The exact text that was committed to, and the key that proves it. Sent with a report. */
export interface Proof {
  payload: string;
  key: string;
}

export const MAX_TEXT = 5000;

const hmacKey = (raw: BufferSource, use: KeyUsage) =>
  crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [use]);

/** `id` is the message's clientId: it ties the text to the one message it was sent as. */
export async function sealPayload(
  id: string,
  content: Readable,
): Promise<{ body: string; commitment: string }> {
  const payload = JSON.stringify(
    content.type === "text"
      ? { v: 1, id, t: "text", text: content.text }
      : { v: 1, id, t: "photo", photo: content.photo },
  );
  const key = crypto.getRandomValues(new Uint8Array(32));
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(key, "sign"), utf8(payload));
  return {
    body: JSON.stringify({ payload, key: toBase64(key) }),
    commitment: toBase64(new Uint8Array(mac)),
  };
}

/** Null when the message can't be trusted to be what its sender committed to. */
export async function openPayload(
  body: unknown,
  expected: { commitment: string; clientId: string },
): Promise<{ content: Readable; proof: Proof } | null> {
  const { payload, key } = (body ?? {}) as Partial<Proof>;
  if (typeof payload !== "string" || typeof key !== "string") return null;
  try {
    const ok = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(fromBase64(key), "verify"),
      fromBase64(expected.commitment),
      utf8(payload),
    );
    if (!ok) return null;
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    // The id is inside the encryption, so the server can't show one message as another
    if (parsed.v !== 1 || parsed.id !== expected.clientId) return null;
    const content = readContent(parsed);
    return content && { content, proof: { payload, key } };
  } catch {
    return null;
  }
}

function readContent(parsed: Record<string, unknown>): Readable | null {
  if (parsed.t === "text" && typeof parsed.text === "string") {
    return { type: "text", text: parsed.text.slice(0, MAX_TEXT) };
  }
  const photo = parsed.t === "photo" ? readPhoto(parsed.photo) : null;
  return photo && { type: "photo", photo };
}

export function readPhoto(value: unknown): PhotoInfo | null {
  const photo = value as Partial<PhotoInfo> | undefined;
  return typeof photo?.info === "string" &&
    /^image\/(jpeg|png|webp|gif)$/.test(photo.mime ?? "") &&
    Number.isFinite(photo.w) &&
    Number.isFinite(photo.h)
    ? (photo as PhotoInfo)
    : null;
}
