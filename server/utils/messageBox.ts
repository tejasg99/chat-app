import crypto from "crypto";
import { env } from "../config/env.ts";
import { logger } from "./logger.ts";

/*
 * Seals the text of messages in chats that aren't end-to-end encrypted, so the database
 * never holds what people wrote in the open. AES-256-GCM, a fresh IV per message, and a
 * key id in each value so the key can be changed without losing history.
 *
 * Unlike encrypted chats (docs/encryption.md), the server can open these: admins read
 * them through the moderation tools, and every look is logged (services/adminChat.service.ts).
 *
 * The key is MESSAGE_ENCRYPTION_KEY. Without it, one is derived from
 * TWO_FACTOR_ENCRYPTION_KEY (required in production), else from JWT_ACCESS_SECRET, with a
 * label of its own so it's independent of the key two-step uses. Old keys stay readable
 * through MESSAGE_ENCRYPTION_PREVIOUS_KEYS (comma separated, the same derivation rules).
 *
 * Stored as "m1.<keyId>.<iv>.<tag>.<ciphertext>", base64url, with `sealed: true` next to it.
 */

const FORMAT = "m1";

interface Key {
  id: string;
  bytes: Buffer;
}

const fromSecret = (secret: string): Buffer =>
  Buffer.from(crypto.hkdfSync("sha256", secret, "chat2vent", "message-content", 32));

const toKey = (bytes: Buffer): Key => ({
  id: crypto.createHash("sha256").update("key-id").update(bytes).digest("base64url").slice(0, 8),
  bytes,
});

let ring: { current: Key; byId: Map<string, Key> } | null = null;

const keyring = () => {
  if (ring) return ring;
  const current = toKey(
    fromSecret(env.messageEncryptionKey || env.twoFactorEncryptionKey || env.jwtAccessSecret),
  );
  const byId = new Map([[current.id, current]]);
  for (const old of env.messageEncryptionPreviousKeys) {
    const key = toKey(fromSecret(old));
    if (!byId.has(key.id)) byId.set(key.id, key);
  }
  ring = { current, byId };
  return ring;
};

/** For tests that change the key settings */
export const resetMessageKeys = (): void => {
  ring = null;
};

/** Sealed text is longer than what was written: this bounds it for 5000 characters of any kind */
export const MAX_SEALED_LENGTH = 30_000;

export const looksSealed = (value: unknown): boolean =>
  typeof value === "string" && value.startsWith(`${FORMAT}.`);

export const sealText = (plain: string): string => {
  const { current } = keyring();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", current.bytes, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [
    FORMAT,
    current.id,
    ...[iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url")),
  ].join(".");
};

/** Throws when the key isn't known, or the value was changed */
export const openText = (sealed: string): string => {
  const [format, keyId, iv, tag, data] = sealed.split(".");
  if (format !== FORMAT || !keyId || !iv || !tag || data === undefined) {
    throw new Error("Unknown sealed message format");
  }
  const key = keyring().byId.get(keyId);
  if (!key)
    throw new Error(`No message key with id ${keyId}: check MESSAGE_ENCRYPTION_PREVIOUS_KEYS`);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key.bytes, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(data, "base64url")),
    decipher.final(),
  ]).toString("utf8");
};

/** What's stored for a message's text: sealed, or empty as it is */
export const sealedContent = (text: string): { content: string; sealed?: true } =>
  text ? { content: sealText(text), sealed: true } : { content: "" };

/** Shown in place of text the server can't open, instead of the ciphertext or nothing */
export const UNREADABLE_TEXT = "This message can't be shown right now.";

/**
 * The text of a stored message (or report copy). Rows from before sealing are read as
 * they are. One that can't be opened is logged and shown as unreadable, so one bad row
 * doesn't take the whole chat down, and nobody is shown ciphertext as if it were text.
 */
export const readableContent = (doc: {
  content?: unknown;
  sealed?: unknown;
  _id?: unknown;
}): string => {
  const content = typeof doc.content === "string" ? doc.content : "";
  if (doc.sealed !== true || content === "") return content;
  try {
    return openText(content);
  } catch (err) {
    logger.error(
      { err, messageId: doc._id ? String(doc._id) : undefined },
      "Couldn't open a sealed message",
    );
    return UNREADABLE_TEXT;
  }
};
