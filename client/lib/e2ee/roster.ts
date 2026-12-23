import { fromBase64, toBase64, utf8 } from "./bytes";

/**
 * The signed member list of an encrypted group (docs/encryption.md, "Groups").
 *
 * The server has to know who is in a group to deliver its messages, so it could also claim
 * that someone is who isn't. Messages are therefore only encrypted for people on a list that
 * an admin's device signed. Each list names the one before it by its hash, so a device that
 * knows one can check every later one, and notices when it's given an older or another one.
 */
export interface Roster {
  v: 1;
  chat: string;
  /** 1, 2, 3… */
  epoch: number;
  /** SHA-256 of the list before this one; null in the first */
  prev: string | null;
  /** The admin who signed it */
  by: string;
  /** Everyone who may read, people with an open invite included, with their identity keys */
  members: { id: string; key: string }[];
  admins: string[];
  /** The encrypted name and photo it goes with */
  profile: { hash: string; by: string } | null;
}

/** A list as the server hands it over. `body` is the exact text that was signed. */
export interface RosterEntry {
  epoch: number;
  body: string;
  signature: string;
}

export const hashOf = async (text: string): Promise<string> =>
  toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(text))));

/** What gets signed. The prefix keeps the signature from meaning anything elsewhere. */
export const signedText = (body: string): string => `c2v-group-1|${body}`;

const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{24}$/.test(value);

/** Null for anything that isn't a proper list for this chat. */
export function parseRoster(body: string, chatId: string): Roster | null {
  let parsed: Partial<Roster>;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const { v, chat, epoch, prev, by, members, admins, profile } = parsed ?? {};
  const ok =
    v === 1 &&
    chat === chatId &&
    Number.isInteger(epoch) &&
    epoch! >= 1 &&
    (prev === null || typeof prev === "string") &&
    isId(by) &&
    Array.isArray(members) &&
    members.every((m) => isId(m?.id) && typeof m.key === "string") &&
    new Set(members.map((m) => m.id)).size === members.length &&
    Array.isArray(admins) &&
    admins.every(isId) &&
    (profile === null || (typeof profile?.hash === "string" && isId(profile.by)));
  return ok ? (parsed as Roster) : null;
}

export const keyIn = (roster: Roster | null, userId: string): string | undefined =>
  roster?.members.find((m) => m.id === userId)?.key;

/** Whether the owner of this identity key signed the list. */
export async function isSigned(entry: RosterEntry, key: string): Promise<boolean> {
  const pad = (text: string) => fromBase64(text + "=".repeat((4 - (text.length % 4)) % 4));
  try {
    const publicKey = await crypto.subtle.importKey("raw", pad(key), "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify(
      "Ed25519",
      publicKey,
      pad(entry.signature),
      utf8(signedText(entry.body)),
    );
  } catch {
    return false;
  }
}

/**
 * The list in `entry`, if it properly follows the one this device trusts: the next number,
 * made on top of it, and signed by someone who was an admin in it, with the key they had.
 */
export async function follow(
  trusted: { roster: Roster; hash: string },
  entry: RosterEntry,
): Promise<Roster | null> {
  const next = parseRoster(entry.body, trusted.roster.chat);
  if (!next || next.epoch !== trusted.roster.epoch + 1 || next.prev !== trusted.hash) return null;
  const key = keyIn(trusted.roster, next.by);
  if (!key || !trusted.roster.admins.includes(next.by)) return null;
  return (await isSigned(entry, key)) ? next : null;
}
