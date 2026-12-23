import { createHmac, timingSafeEqual } from "node:crypto";
import type { EncryptedBody } from "../types/index.ts";

/*
 * Checking a report of an encrypted message (message franking, M15).
 *
 * The sender's device encrypts the text together with a random key, and gives the server
 * HMAC-SHA256(key, text) beside the ciphertext. The recipient's device refuses a message
 * that doesn't match. To report it they reveal the text and the key: only the text the
 * sender really sent gives the stored HMAC, so a report can't be made up, and the sender
 * can't send something their HMAC wouldn't prove.
 */

export interface Reveal {
  messageId: string;
  payload: string;
  key: string;
}

export type RevealedContent =
  | { type: "text"; text: string }
  | { type: "photo"; photoKey: { info: string; mime: string } };

/** What the message said, or null when the proof doesn't fit it. */
export const checkReveal = (
  { payload, key }: Reveal,
  message: { encrypted?: EncryptedBody; clientId?: string },
): RevealedContent | null => {
  if (!message.encrypted) return null;
  const made = createHmac("sha256", Buffer.from(key, "base64")).update(payload, "utf8").digest();
  const stored = Buffer.from(message.encrypted.commitment, "base64");
  if (made.length !== stored.length || !timingSafeEqual(made, stored)) return null;

  let said: Record<string, unknown>;
  try {
    said = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return null;
  }
  // The text names the one message it was sent as
  if (said.v !== 1 || said.id !== message.clientId) return null;
  if (said.t === "text" && typeof said.text === "string") {
    return { type: "text", text: said.text.slice(0, 5000) };
  }
  const photo = said.photo as { info?: unknown; mime?: unknown } | undefined;
  if (
    said.t === "photo" &&
    typeof photo?.info === "string" &&
    photo.info.length <= 2000 &&
    typeof photo.mime === "string" &&
    /^image\/(jpeg|png|webp|gif)$/.test(photo.mime)
  ) {
    return { type: "photo", photoKey: { info: photo.info, mime: photo.mime } };
  }
  return null;
};
