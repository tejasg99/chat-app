import type { OlmMachine, OtherUserIdentity } from "@matrix-org/matrix-sdk-crypto-wasm";
import type { EngineOptions, Envelope } from "./engine";
import { sealPayload, readPhoto, type PhotoInfo, type Readable } from "./payload";
import {
  follow,
  hashOf,
  isSigned,
  keyIn,
  parseRoster,
  signedText,
  type Roster,
  type RosterEntry,
} from "./roster";
import type { CryptoLib } from "./wasm";

/** An encrypted group as the server describes it. What it says about people gets checked. */
export interface GroupRef {
  chatId: string;
  members: string[];
  admins: string[];
  /** People with an open invite. Only admins are told. */
  invited: string[];
  epoch: number;
  profile: SealedProfile | null;
}

/** The name and photo as the server holds them, and who encrypted them */
export interface SealedProfile {
  ciphertext: string;
  by: string;
}

export interface GroupProfile {
  name: string;
  photo: PhotoInfo | null;
}

export interface GroupView {
  /**
   * "ok": the member list checks out. "missing": nobody signed one yet, so nothing can be
   * sent. "unconfirmed": it doesn't follow from the one this device knew, so nothing is
   * sent until someone here looks at it.
   */
  status: "ok" | "missing" | "unconfirmed";
  epoch: number;
  /** Who signed the current list */
  signer: string | null;
  /** Null when this device can't read it (yet) */
  profile: GroupProfile | null;
  /** In the group according to the server, but nobody encrypts to them until an admin confirms */
  unconfirmed: { id: string; reason: "new" | "changed" }[];
  /** Their identity changed after you verified it: nothing is sent until you decide */
  blocked: string[];
  /** On the list but not in the group any more: an admin's app takes them off */
  gone: string[];
  /** This device may sign the next list */
  canSign: boolean;
}

export interface GroupChange {
  add?: string[];
  remove?: string[];
  /** Take these people's current keys: someone looked at them and said yes */
  confirm?: string[];
  promote?: string;
  demote?: string;
  profile?: GroupProfile;
}

export interface SignedRoster {
  body: string;
  signature: string;
  /** The name and photo encrypted again, when they changed or for people who are new */
  profile?: string;
}

export class GroupError extends Error {
  constructor(
    readonly code: "missing" | "unconfirmed" | "not-signer" | "no-device" | "changed",
    message: string,
  ) {
    super(message);
    this.name = "GroupError";
  }
}

/** What this device remembers about a group. Nothing secret, but it has to survive a reload. */
interface Note {
  epoch: number;
  hash: string;
  /** Hash of the devices the last message was encrypted for */
  recipients?: string;
}

/** What the engine lends this part of itself */
export interface GroupHost {
  lib: CryptoLib;
  machine: OlmMachine;
  options: EngineOptions;
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  flush(): Promise<void>;
  /** Makes sure these people's keys are here; `again` asks even if they are */
  know(userIds: string[], again?: boolean): Promise<void>;
  keyOf(userId: string): Promise<string | null>;
  other(userId: string): Promise<OtherUserIdentity | undefined>;
  /** Devices their owner signed */
  devicesOf(userId: string): Promise<string[]>;
  /** Sends the room's current key to everyone's devices */
  share(chatId: string, userIds: string[]): Promise<void>;
  encryptEvent(chatId: string, type: string, body: string): Promise<string>;
  decryptEvent(
    chatId: string,
    senderId: string,
    ciphertext: string,
  ): Promise<{ type: string; content: unknown }>;
  dropRoomKey(chatId: string): Promise<void>;
}

type Loaded =
  | { status: "ok"; roster: Roster; hash: string }
  | { status: "missing"; roster: null; hash: null }
  | { status: "unconfirmed"; roster: Roster | null; hash: string | null };

/** The server's answers come in pages of this many (roster.service.ts) */
const PAGE = 100;

/** Encrypted groups (M16): who messages are for, and the group's name and photo. */
export class Groups {
  private readonly loaded = new Map<string, Loaded>();
  private readonly profiles = new Map<string, GroupProfile>();
  /** First lists this device signed, by chat: what comes back has to build on them */
  private readonly started = new Map<string, Note>();

  constructor(private readonly host: GroupHost) {}

  // ─── What this device remembers ─────────────────────────────────────────────

  private note(chatId: string): Note | null {
    try {
      const note = JSON.parse(this.host.options.notes?.read(chatId) ?? "null") as Note | null;
      return note && typeof note.hash === "string" && Number.isInteger(note.epoch) ? note : null;
    } catch {
      return null;
    }
  }

  private remember(chatId: string, note: Note | null): void {
    this.host.options.notes?.write(chatId, note && JSON.stringify(note));
  }

  // ─── Checking the member list ───────────────────────────────────────────────

  private async latest(chatId: string): Promise<{ roster: Roster; entry: RosterEntry } | null> {
    const [entry] = await this.host.options.transport.roster(chatId, null);
    const roster = entry && parseRoster(entry.body, chatId);
    return roster ? { roster, entry } : null;
  }

  private async load(ref: GroupRef): Promise<Loaded> {
    const { chatId } = ref;
    const before = this.loaded.get(chatId);
    if (before?.status === "ok" && before.roster.epoch >= ref.epoch) return before;
    const result = await this.check(chatId);
    this.loaded.set(chatId, result);
    if (result.status === "ok") {
      const { recipients } = this.note(chatId) ?? {};
      this.remember(chatId, { epoch: result.roster.epoch, hash: result.hash, recipients });
    }
    return result;
  }

  private async check(chatId: string): Promise<Loaded> {
    const note = this.note(chatId) ?? (await this.ownStart(chatId));
    if (!note) {
      // The first list this device sees is taken as it is. Later ones have to follow from it
      const first = await this.latest(chatId);
      if (!first) return { status: "missing", roster: null, hash: null };
      const { roster, entry } = first;
      const hash = await hashOf(entry.body);
      // An admin who left signed as their last act, so they needn't be on it themselves
      const key = keyIn(roster, roster.by);
      if (key && !(await isSigned(entry, key))) return { status: "unconfirmed", roster, hash };
      return { status: "ok", roster, hash };
    }

    let trusted: { roster: Roster; hash: string } | null = null;
    let since = note.epoch;
    for (;;) {
      const page = await this.host.options.transport.roster(chatId, since);
      for (const entry of page) {
        if (!trusted) {
          // The one this device knew has to be there still, unchanged
          const hash = await hashOf(entry.body);
          const roster = parseRoster(entry.body, chatId);
          if (!roster || roster.epoch !== note.epoch || hash !== note.hash) break;
          trusted = { roster, hash };
        } else if (entry.epoch > trusted.roster.epoch) {
          const next: Roster | null =
            (await follow(trusted, entry)) ?? (await this.signedHere(trusted, entry));
          if (!next) return this.unconfirmed(chatId);
          trusted = { roster: next, hash: await hashOf(entry.body) };
        }
      }
      if (!trusted) return this.unconfirmed(chatId);
      if (page.length < PAGE) return { status: "ok", ...trusted };
      since = trusted.roster.epoch;
    }
  }

  /** The group's first list, if this device made it and the server took it. */
  private async ownStart(chatId: string): Promise<Note | null> {
    const mine = this.started.get(chatId);
    if (!mine) return null;
    const [first] = await this.host.options.transport.roster(chatId, 1);
    if (!first) return null; // It never got there
    // Another admin who turned encryption on at the same moment may have been faster
    const other = parseRoster(first.body, chatId)?.by !== this.host.options.userId;
    return other ? null : mine;
  }

  /** A list this account signed itself, e.g. after taking over from an admin who left */
  private async signedHere(
    trusted: { roster: Roster; hash: string },
    entry: RosterEntry,
  ): Promise<Roster | null> {
    const { userId } = this.host.options;
    const roster = parseRoster(entry.body, trusted.roster.chat);
    const key = await this.host.keyOf(userId);
    if (!roster || !key || roster.by !== userId || roster.prev !== trusted.hash) return null;
    return (await isSigned(entry, key)) ? roster : null;
  }

  private async unconfirmed(chatId: string): Promise<Loaded> {
    const latest = await this.latest(chatId);
    return {
      status: "unconfirmed",
      roster: latest?.roster ?? null,
      hash: latest && (await hashOf(latest.entry.body)),
    };
  }

  /** You've looked at who's in the group and want to go on with the list the server has. */
  accept(ref: GroupRef): Promise<void> {
    return this.host.exclusive(async () => {
      this.loaded.delete(ref.chatId);
      const latest = await this.latest(ref.chatId);
      this.remember(
        ref.chatId,
        latest && { epoch: latest.roster.epoch, hash: await hashOf(latest.entry.body) },
      );
    });
  }

  // ─── Looking at a group ─────────────────────────────────────────────────────

  view(ref: GroupRef): Promise<GroupView> {
    return this.host.exclusive(async () => {
      const { userId } = this.host.options;
      const { status, roster } = await this.load(ref);
      const people = ref.members;
      await this.host.know([userId, ...people]);
      const unconfirmed: GroupView["unconfirmed"] = [];
      const blocked: string[] = [];
      for (const id of status === "ok" ? people : []) {
        const listed = keyIn(roster, id);
        if (!listed) unconfirmed.push({ id, reason: "new" });
        else if (listed !== (await this.host.keyOf(id))) {
          unconfirmed.push({ id, reason: "changed" });
        } else if (id !== userId && (await this.host.other(id))?.hasVerificationViolation()) {
          blocked.push(id);
        }
      }
      const here = new Set([...ref.members, ...ref.invited]);
      return {
        status,
        epoch: roster?.epoch ?? 0,
        signer: roster?.by ?? null,
        profile: await this.checkedProfile(ref, roster),
        unconfirmed,
        blocked,
        gone:
          // Only admins are told about invites, so nobody else can tell who is gone
          status === "ok" && ref.admins.includes(userId)
            ? roster!.members.map((m) => m.id).filter((id) => !here.has(id))
            : [],
        canSign: status !== "unconfirmed" && (await this.maySign(ref, roster)),
      };
    });
  }

  /** The profile, unless the server gave out another one than the list names. */
  private async checkedProfile(ref: GroupRef, roster: Roster | null): Promise<GroupProfile | null> {
    const { profile, chatId } = ref;
    if (!profile) return null;
    if (roster) {
      const named = roster.profile;
      if (named?.by !== profile.by || named.hash !== (await hashOf(profile.ciphertext))) return null;
    }
    return this.openProfile(chatId, profile);
  }

  /** Also used for an invite, before there's a member list to check it against. */
  async openProfile(chatId: string, sealed: SealedProfile): Promise<GroupProfile | null> {
    const known = this.profiles.get(sealed.ciphertext);
    if (known) return known;
    try {
      const { type, content } = await this.host.decryptEvent(chatId, sealed.by, sealed.ciphertext);
      const body = content as { v?: unknown; name?: unknown; photo?: unknown };
      if (type !== "c2v.group" || body.v !== 1 || typeof body.name !== "string") return null;
      const profile = { name: body.name.slice(0, 100), photo: readPhoto(body.photo) };
      this.profiles.set(sealed.ciphertext, profile);
      return profile;
    } catch {
      return null; // Its key hasn't arrived, or never will
    }
  }

  // ─── Signing a new list ─────────────────────────────────────────────────────

  /**
   * An admin on the current list can. So can one the server made admin when no other is left
   * (the last one deleted their account, or started over with new keys). Everyone else's
   * device then can't check it, and asks its owner.
   */
  private async maySign(ref: GroupRef, roster: Roster | null): Promise<boolean> {
    const { userId } = this.host.options;
    if (!ref.admins.includes(userId)) return false;
    if (!roster) return true;
    const isStill = async (id: string) =>
      ref.admins.includes(id) && keyIn(roster, id) === (await this.host.keyOf(id));
    if (roster.admins.includes(userId) && (await isStill(userId))) return true;
    const others = roster.admins.filter((id) => id !== userId && ref.members.includes(id));
    return !(await Promise.all(others.map(isStill))).some(Boolean);
  }

  /** The next member list, for the server to store together with the change it's for. */
  sign(ref: GroupRef, change: GroupChange): Promise<SignedRoster> {
    return this.host.exclusive(async () => {
      const { userId } = this.host.options;
      // Always from what the server has now: someone else may have signed meanwhile
      this.loaded.delete(ref.chatId);
      const { status, roster, hash } = await this.load(ref);
      if (status === "unconfirmed") throw unconfirmed();

      const { add = [], remove = [], confirm = [], promote, demote } = change;
      const vouched = new Set([...add, ...confirm]);
      await this.host.know([userId, ...ref.members, ...ref.invited]);
      if (vouched.size > 0) await this.host.know([...vouched], true);
      if (!(await this.maySign(ref, roster))) {
        throw new GroupError(
          "not-signer",
          "Another admin has to confirm you before you can change this group",
        );
      }

      const removed = new Set(remove);
      const here = [...new Set([...ref.members, ...ref.invited, ...add])];
      const members: Roster["members"] = [];
      for (const id of here.filter((id) => !removed.has(id))) {
        const listed = keyIn(roster, id);
        // People this device wasn't asked about keep the key they had, or stay off the list:
        // never picked up silently because the server says they're here
        const key = vouched.has(id) || id === userId ? await this.host.keyOf(id) : listed;
        if (key) members.push({ id, key });
        else if (vouched.has(id)) {
          throw new GroupError("no-device", "Someone here hasn't set up encrypted chats yet");
        }
      }

      const listed = new Set(members.map((m) => m.id));
      const admins = [
        ...new Set([
          ...(roster ? roster.admins.filter((id) => ref.admins.includes(id)) : ref.admins),
          userId,
          ...(promote ? [promote] : []),
        ]),
      ].filter((id) => id !== demote && listed.has(id));

      let profile = roster?.profile ?? null;
      let ciphertext: string | undefined;
      const isNew = vouched.size > 0 || !roster?.admins.includes(userId);
      const content =
        change.profile ?? (isNew && ref.profile ? await this.checkedProfile(ref, roster) : null);
      if (content) {
        ciphertext = await this.sealProfile(ref.chatId, content, members);
        profile = { hash: await hashOf(ciphertext), by: userId };
      }

      const body = JSON.stringify({
        v: 1,
        chat: ref.chatId,
        epoch: (roster?.epoch ?? 0) + 1,
        prev: hash,
        by: userId,
        members,
        admins,
        profile,
      } satisfies Roster);
      if (!roster) this.started.set(ref.chatId, { epoch: 1, hash: await hashOf(body) });
      return {
        body,
        signature: await this.signature(body),
        ...(ciphertext && { profile: ciphertext }),
      };
    });
  }

  /** By the account's identity key, so it holds whichever of its devices made it. */
  private async signature(body: string): Promise<string> {
    const { machine, options } = this.host;
    const key = await this.host.keyOf(options.userId);
    const made = JSON.parse((await machine.sign(signedText(body))).asJSON()) as Record<
      string,
      Record<string, string>
    >;
    const signature = Object.values(made)[0]?.[`ed25519:${key}`];
    if (!signature) throw new Error("This device doesn't hold the account's identity keys");
    return signature;
  }

  /**
   * Under a key of its own, dropped before and after: people who are only invited get this
   * one, and mustn't be able to open messages with it.
   */
  private async sealProfile(
    chatId: string,
    { name, photo }: GroupProfile,
    members: Roster["members"],
  ): Promise<string> {
    const readers = [];
    for (const { id, key } of members) if ((await this.host.keyOf(id)) === key) readers.push(id);
    await this.host.dropRoomKey(chatId);
    try {
      await this.host.share(chatId, readers);
      return await this.host.encryptEvent(
        chatId,
        "c2v.group",
        JSON.stringify({ v: 1, name, ...(photo && { photo }) }),
      );
    } finally {
      await this.host.dropRoomKey(chatId);
    }
  }

  // ─── Messages ───────────────────────────────────────────────────────────────

  /**
   * Encrypts for the people who are both on the signed list and in the group, with the keys
   * the list has for them. Whenever that's another set of devices than last time (someone
   * joined, left or added a device), a new message key is made first.
   */
  encrypt(ref: GroupRef, clientId: string, content: Readable): Promise<Envelope & { epoch: number }> {
    return this.host.exclusive(async () => {
      const { userId } = this.host.options;
      const { chatId } = ref;
      const { status, roster } = await this.load(ref);
      if (status === "unconfirmed") throw unconfirmed();
      if (status === "missing") {
        throw new GroupError("missing", "An admin has to finish setting up this group first");
      }
      await this.host.know([userId, ...ref.members]);
      await this.host.flush();

      const readers = [userId];
      for (const { id, key } of roster.members) {
        if (id === userId || !ref.members.includes(id)) continue;
        if ((await this.host.keyOf(id)) !== key) continue;
        if ((await this.host.other(id))?.hasVerificationViolation()) {
          throw new GroupError(
            "changed",
            "Someone's security number changed since you verified it. Check it before you send",
          );
        }
        readers.push(id);
      }

      const devices = [];
      for (const id of readers) {
        for (const device of await this.host.devicesOf(id)) devices.push(`${id}:${device}`);
      }
      const recipients = await hashOf(devices.sort().join(" "));
      if (this.note(chatId)?.recipients !== recipients) await this.host.dropRoomKey(chatId);
      await this.host.share(chatId, readers);
      const { body, commitment } = await sealPayload(clientId, content);
      const ciphertext = await this.host.encryptEvent(chatId, "c2v.message", body);
      this.remember(chatId, { ...this.note(chatId)!, recipients });
      return { ciphertext, commitment, epoch: roster.epoch };
    });
  }
}

const unconfirmed = () =>
  new GroupError(
    "unconfirmed",
    "This group's member list changed in a way this device can't check. Look at it first",
  );
