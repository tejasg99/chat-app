import { generateMnemonic, mnemonicToEntropy, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { fromBase64, fromUtf8, toBase64, utf8, type Bytes } from "./bytes";

/**
 * The recovery phrase: 12 words (128 random bits) made on the device. The server never
 * sees it, only things encrypted with keys derived from it, so nobody can reset it.
 */
export const newPhrase = (): string => generateMnemonic(wordlist, 128);

/** Tidies what someone typed: case, line breaks, numbering and double spaces. */
export const cleanPhrase = (typed: string): string =>
  typed
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();

export const isPhrase = (typed: string): boolean =>
  validateMnemonic(cleanPhrase(typed), wordlist);

export interface RecoveryKeys {
  /** Curve25519 private key that opens the message key backup */
  backup: Bytes;
  /** AES-256-GCM key that opens the sealed identity keys */
  seal: Bytes;
  /** Key of the spare ("dehydrated") device that collects keys while you're signed out */
  spare: Bytes;
}

/**
 * Three independent keys from the phrase (HKDF-SHA256). The phrase has 128 bits of
 * entropy, so no slow password hash is needed. The account id is the salt.
 */
export async function recoveryKeys(phrase: string, userId: string): Promise<RecoveryKeys> {
  const entropy = mnemonicToEntropy(cleanPhrase(phrase), wordlist) as Bytes;
  const base = await crypto.subtle.importKey("raw", entropy, "HKDF", false, ["deriveBits"]);
  const derive = async (purpose: string): Promise<Bytes> =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: utf8(`chat2vent:${userId}`),
          info: utf8(`chat2vent recovery v1 ${purpose}`),
        },
        base,
        256,
      ),
    );
  const [backup, seal, spare] = await Promise.all([
    derive("backup"),
    derive("identity"),
    derive("spare device"),
  ]);
  return { backup, seal, spare };
}

export interface IdentitySecrets {
  master: string;
  selfSigning: string;
  userSigning: string;
}

const sealKey = (raw: Bytes) =>
  crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

/** Encrypts the private identity keys for the server to hold. */
export async function sealIdentity(
  secrets: IdentitySecrets,
  key: Bytes,
  userId: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: utf8(userId) },
    await sealKey(key),
    utf8(JSON.stringify(secrets)),
  );
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

/** Null when the phrase is a valid one but not this account's. */
export async function openIdentity(
  sealed: string,
  key: Bytes,
  userId: string,
): Promise<IdentitySecrets | null> {
  const [version, iv, data] = sealed.split(".");
  if (version !== "v1" || !iv || !data) return null;
  try {
    const opened = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(iv), additionalData: utf8(userId) },
      await sealKey(key),
      fromBase64(data),
    );
    return JSON.parse(fromUtf8(new Uint8Array(opened))) as IdentitySecrets;
  } catch {
    return null;
  }
}
