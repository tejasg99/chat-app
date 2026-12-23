import type { OlmMachine, OtherUserIdentity } from "@matrix-org/matrix-sdk-crypto-wasm";
import { toBase64, utf8, type Bytes } from "./bytes";
import { Groups } from "./groups";
import { openPayload, sealPayload, type Proof, type Readable } from "./payload";
import { openIdentity, sealIdentity, type RecoveryKeys } from "./recovery";
import type { CryptoAccount, ToDeviceEvent, Transport } from "./transport";
import { loadCrypto, type CryptoLib } from "./wasm";

/**
 * One device's encryption: the library's state machine plus the calls it needs the server
 * to carry. Nothing here depends on the browser UI, so the tests (here and in the server)
 * run exactly this code.
 *
 * The library speaks Matrix, so people are "@<id>:c2v" and chats "!<id>:c2v" inside it.
 */
const DOMAIN = "c2v";
const mxid = (userId: string) => `@${userId}:${DOMAIN}`;
const room = (chatId: string) => `!${chatId}:${DOMAIN}`;
const plainId = (id: string) => id.slice(1, -(DOMAIN.length + 1));

export interface Envelope {
  ciphertext: string;
  commitment: string;
}

/** A message as the server handed it over. */
export interface SealedMessage extends Envelope {
  id: string;
  chatId: string;
  senderId: string;
  clientId: string;
}

export type Opened =
  | {
      status: "open";
      content: Readable;
      proof: Proof;
      /** False when the key came from the backup or an unknown device: the server could
       *  have swapped who sent it, so the chat says so */
      senderKnown: boolean;
    }
  /** The key hasn't arrived yet; worth trying again after the next sync */
  | { status: "waiting" }
  /** It will never open here, or it isn't what its sender committed to */
  | { status: "failed"; reason: "tampered" | "sender" | "broken" };

export interface PeerSafety {
  /** 60 digits both people see the same, or null when they have no identity (yet) */
  number: string | null;
  verified: boolean;
  /** Their identity isn't the one this device saw first */
  changed: boolean;
  /** It changed after you verified them: nothing is sent until you decide */
  blocked: boolean;
}

/** The other person can't be sent encrypted messages right now. */
export class PeerUnavailableError extends Error {
  constructor(readonly reason: "no-device" | "changed") {
    super(
      reason === "changed"
        ? "Their security number changed since you verified it. Check it before you send"
        : "They have no device that can receive encrypted messages right now",
    );
    this.name = "PeerUnavailableError";
  }
}

export interface EngineOptions {
  userId: string;
  deviceId: string;
  transport: Transport;
  /** IndexedDB store; in memory without it (tests) */
  store?: { name: string; key: Bytes };
  /** Where it remembers which member list of a group it saw last. Survives reloads. */
  notes?: { read(chatId: string): string | null; write(chatId: string, value: string | null): void };
}

/** Ten random capital letters and digits. */
export function newDeviceId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 letters, so no bias
  return [...crypto.getRandomValues(new Uint8Array(10))].map((b) => alphabet[b % 32]).join("");
}

export class E2eeEngine {
  /** Called when keys for more messages arrived */
  onKeys: () => void = () => {};
  /** Called when someone's identity changed */
  onIdentity: (userId: string) => void = () => {};

  /** Encrypted groups */
  readonly groups: Groups;

  private token: string | null = null;
  /** Which message id each opened message was shown under */
  private readonly shown = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly lib: CryptoLib,
    private readonly machine: OlmMachine,
    private readonly options: EngineOptions,
  ) {
    this.groups = new Groups({
      lib,
      machine,
      options,
      exclusive: (work) => this.exclusive(work),
      flush: () => this.flush(),
      know: (ids, again) => this.know(ids, again),
      keyOf: async (id) => {
        const identity = await machine.getIdentity(this.user(id));
        return identity ? masterKeyOf(identity.masterKey) : null;
      },
      other: (id) => this.other(id),
      devicesOf: (id) => this.signedDevices(id),
      share: (chatId, ids) => this.share(chatId, ids),
      encryptEvent: (chatId, type, body) =>
        machine.encryptRoomEvent(new lib.RoomId(room(chatId)), type, body),
      decryptEvent: async (chatId, senderId, ciphertext) => {
        const { event } = await this.open(chatId, "group", senderId, ciphertext);
        return JSON.parse(event);
      },
      dropRoomKey: async (chatId) =>
        void (await machine.invalidateGroupSession(new lib.RoomId(room(chatId)))),
    });
  }

  static async open(options: EngineOptions): Promise<E2eeEngine> {
    const lib = await loadCrypto();
    const user = new lib.UserId(mxid(options.userId));
    const device = new lib.DeviceId(options.deviceId);
    const machine = options.store
      ? await lib.OlmMachine.initFromStore(
          user,
          device,
          await lib.StoreHandle.openWithKey(options.store.name, options.store.key),
        )
      : await lib.OlmMachine.initialize(user, device);
    // Devices never ask each other for old keys: the backup does that job
    machine.roomKeyRequestsEnabled = false;
    machine.roomKeyForwardingEnabled = false;
    const notes = new Map<string, string>();
    const engine = new E2eeEngine(lib, machine, {
      notes: {
        read: (id) => notes.get(id) ?? null,
        write: (id, value) => void (value ? notes.set(id, value) : notes.delete(id)),
      },
      ...options,
    });
    machine.registerRoomKeyUpdatedCallback(async () => engine.onKeys());
    machine.registerUserIdentityUpdatedCallback(async (id) =>
      engine.onIdentity(plainId(id.toString())),
    );
    return engine;
  }

  get deviceId(): string {
    return this.options.deviceId;
  }

  close(): void {
    this.machine.close();
  }

  // ─── One thing at a time ────────────────────────────────────────────────────
  // Sending and syncing both ask the library for requests and mark them done.

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => {});
    return run;
  }

  private get trust() {
    return new this.lib.DecryptionSettings(this.lib.TrustRequirement.CrossSignedOrLegacy);
  }
  private user(userId: string) {
    return new this.lib.UserId(mxid(userId));
  }

  /** Carries out everything the library is waiting for (keys to upload, people to look up). */
  private async flush(): Promise<void> {
    const { RequestType } = this.lib;
    const { transport } = this.options;
    // A few rounds: answering one request can produce the next
    for (let round = 0; round < 5; round++) {
      const requests = await this.machine.outgoingRequests();
      if (requests.length === 0) return;
      for (const request of requests) {
        const { id, type } = request;
        const body = (request as { body: string }).body;
        let answer = "{}";
        if (type === RequestType.KeysUpload) {
          const { oneTimeKeys } = await transport.uploadKeys(this.deviceId, body);
          answer = JSON.stringify({ one_time_key_counts: { signed_curve25519: oneTimeKeys } });
        } else if (type === RequestType.KeysQuery) {
          const users = Object.keys(JSON.parse(body).device_keys).map(plainId);
          answer = await transport.queryKeys(users);
        } else if (type === RequestType.KeysClaim) {
          answer = await transport.claimKeys(body);
        } else if (type === RequestType.SignatureUpload) {
          await transport.uploadSignatures(body);
        } else if (type === RequestType.ToDevice) {
          const { event_type, txn_id } = request as { event_type: string; txn_id: string };
          await this.sendToDevice(event_type, txn_id, body);
        }
        await this.machine.markRequestAsSent(id!, type, answer);
      }
    }
  }

  private async sendToDevice(type: string, id: string, body: string): Promise<void> {
    // Requests for secrets or old keys are answered by the recovery phrase instead
    if (type !== "m.room.encrypted" && type !== "m.room_key.withheld") return;
    // The library hands over { messages } or the messages themselves
    const parsed = JSON.parse(body);
    await this.options.transport.sendToDevice(id, type, JSON.stringify(parsed.messages ?? parsed));
  }

  // ─── Setting up ─────────────────────────────────────────────────────────────

  private backupKey(keys: RecoveryKeys) {
    return this.lib.BackupDecryptionKey.fromBase64(toBase64(keys.backup));
  }

  /** Makes a new identity for the account and this device its first member. */
  async setup(keys: RecoveryKeys, replace = false): Promise<void> {
    const { transport, userId } = this.options;
    await this.exclusive(async () => {
      const boot = await this.machine.bootstrapCrossSigning(true);
      const secrets = await this.identitySecrets();
      const signing = JSON.parse(boot.uploadSigningKeysRequest.body);
      const { backupVersion } = await transport.setup({
        keys: {
          master: JSON.stringify(signing.master_key),
          selfSigning: JSON.stringify(signing.self_signing_key),
          userSigning: JSON.stringify(signing.user_signing_key),
        },
        sealed: await sealIdentity(secrets, keys.seal, userId),
        backupKey: this.backupKey(keys).megolmV1PublicKey.publicKeyBase64,
        replace,
      });
      if (boot.uploadKeysRequest) {
        const request = boot.uploadKeysRequest as { id: string; type: number; body: string };
        const { oneTimeKeys } = await transport.uploadKeys(this.deviceId, request.body);
        await this.machine.markRequestAsSent(
          request.id,
          request.type,
          JSON.stringify({ one_time_key_counts: { signed_curve25519: oneTimeKeys } }),
        );
      }
      await this.flush();
      await transport.uploadSignatures(boot.uploadSignaturesRequest.body);
      await this.enableBackup(keys, backupVersion);
      await this.refreshPeople([userId]);
      await this.replaceSpare(keys);
    });
  }

  /**
   * Adds this device to an account that's already set up. False when the phrase isn't
   * this account's.
   */
  async unlock(keys: RecoveryKeys, account: CryptoAccount): Promise<boolean> {
    const { transport, userId } = this.options;
    if (!account.sealed || !account.backup) return false;
    const secrets = await openIdentity(account.sealed, keys.seal, userId);
    if (!secrets) return false;
    const { version } = account.backup;
    await this.exclusive(async () => {
      await this.flush();
      await this.refreshPeople([userId]);
      await this.machine.importCrossSigningKeys(
        secrets.master,
        secrets.selfSigning,
        secrets.userSigning,
      );
      const device = await this.machine.getDevice(
        this.user(userId),
        new this.lib.DeviceId(this.deviceId),
      );
      const signatures = await device!.verify();
      await transport.uploadSignatures(signatures.body);
      const own = await this.machine.getIdentity(this.user(userId));
      if (own && !own.isVerified()) await transport.uploadSignatures((await own.verify()).body);
      await this.enableBackup(keys, version);
      await this.restoreBackup(keys, version);
      await this.openSpare(keys);
      await this.replaceSpare(keys);
      await this.refreshPeople([userId]);
    });
    this.onKeys();
    return true;
  }

  /** A new phrase: the same identity sealed again, and a fresh backup only it can open. */
  async changeRecovery(keys: RecoveryKeys): Promise<void> {
    const { transport, userId } = this.options;
    await this.exclusive(async () => {
      const { backupVersion } = await transport.changeRecovery({
        sealed: await sealIdentity(await this.identitySecrets(), keys.seal, userId),
        backupKey: this.backupKey(keys).megolmV1PublicKey.publicKeyBase64,
      });
      await this.machine.disableBackup();
      await this.enableBackup(keys, backupVersion);
      await this.replaceSpare(keys);
      await this.drainBackup();
    });
  }

  /** False when the phrase was changed on another device: this one can't back up any more. */
  async knowsBackup(account: CryptoAccount): Promise<boolean> {
    const { backupVersion } = await this.machine.getBackupKeys();
    return !!account.backup && backupVersion === account.backup.version;
  }

  /**
   * Takes over a phrase that was changed on another device. It must be typed in: a backup
   * key that only the server vouches for could be the server's own.
   */
  async adoptRecovery(keys: RecoveryKeys, account: CryptoAccount): Promise<boolean> {
    const { sealed, backup } = account;
    if (!sealed || !backup) return false;
    if (!(await openIdentity(sealed, keys.seal, this.options.userId))) return false;
    await this.exclusive(async () => {
      await this.machine.disableBackup();
      await this.enableBackup(keys, backup.version);
      await this.replaceSpare(keys);
      await this.drainBackup();
    });
    return true;
  }

  private async identitySecrets() {
    const exported = await this.machine.exportCrossSigningKeys();
    if (!exported?.masterKey || !exported.self_signing_key || !exported.userSigningKey) {
      throw new Error("This device doesn't hold the account's identity keys");
    }
    return {
      master: exported.masterKey,
      selfSigning: exported.self_signing_key,
      userSigning: exported.userSigningKey,
    };
  }

  // ─── Backup of message keys ─────────────────────────────────────────────────

  private async enableBackup(keys: RecoveryKeys, version: string): Promise<void> {
    const key = this.backupKey(keys);
    await this.machine.enableBackupV1(key.megolmV1PublicKey.publicKeyBase64, version);
    await this.machine.saveBackupDecryptionKey(key, version);
  }

  /** Uploads message keys that aren't in the backup yet. */
  backUp(): Promise<void> {
    return this.exclusive(() => this.drainBackup());
  }

  private async drainBackup(): Promise<void> {
    if (!(await this.machine.isBackupEnabled())) return;
    for (;;) {
      const request = await this.machine.backupRoomKeys();
      if (!request) return;
      await this.options.transport.putBackup(request.version, request.body);
      await this.machine.markRequestAsSent(request.id, request.type, '{"count":0,"etag":"0"}');
    }
  }

  private async restoreBackup(keys: RecoveryKeys, version: string): Promise<void> {
    const key = this.backupKey(keys);
    let cursor: string | null = null;
    do {
      const page = await this.options.transport.getBackup(version, cursor);
      const rooms = new Map<string, Map<string, unknown>>();
      for (const { room: roomId, session, data } of page.keys) {
        try {
          const { ephemeral, mac, ciphertext } = data.session_data;
          const opened = JSON.parse(key.decryptV1(ephemeral, mac, ciphertext));
          if (!rooms.has(roomId)) rooms.set(roomId, new Map());
          rooms.get(roomId)!.set(session, { ...opened, session_id: session });
        } catch {
          // One damaged entry mustn't cost the rest of the history
        }
      }
      const byRoom = new Map([...rooms].map(([id, map]) => [new this.lib.RoomId(id), map]));
      if (byRoom.size > 0) {
        await this.machine.importBackedUpRoomKeys(byRoom, () => {}, version);
      }
      cursor = page.next;
    } while (cursor);
  }

  // ─── The spare device: collects keys while none of your devices is signed in ─

  private async spareKey(keys?: RecoveryKeys) {
    const devices = this.machine.dehydratedDevices();
    if (!keys) return devices.getDehydratedDeviceKey();
    const key = this.lib.DehydratedDeviceKey.createKeyFromArray(keys.spare);
    await devices.saveDehydratedDeviceKey(key);
    return devices.getDehydratedDeviceKey();
  }

  private async replaceSpare(keys?: RecoveryKeys): Promise<void> {
    const key = await this.spareKey(keys);
    if (!key) return;
    const spare = await this.machine.dehydratedDevices().create();
    const request = await spare.keysForUpload("Spare device", key);
    await this.options.transport.putSpare(request.body);
  }

  /** Replaces the spare, once everything it was sent is safely in the backup. */
  renewSpare(): Promise<void> {
    return this.exclusive(async () => {
      await this.drainBackup();
      await this.replaceSpare();
    });
  }

  private async openSpare(keys: RecoveryKeys): Promise<void> {
    const { transport } = this.options;
    const spare = await transport.getSpare();
    if (!spare) return;
    const key = (await this.spareKey(keys))!;
    const device = await this.machine
      .dehydratedDevices()
      .rehydrate(key, new this.lib.DeviceId(spare.deviceId), spare.data);
    let cursor: string | null = null;
    do {
      const page = await transport.spareEvents(spare.deviceId, cursor);
      if (page.events.length > 0) {
        await this.meet(page.events);
        await device.receiveEvents(JSON.stringify(page.events.map((e) => e.event)), this.trust);
      }
      cursor = page.next;
    } while (cursor);
    await this.drainBackup();
  }

  // ─── Staying up to date ─────────────────────────────────────────────────────

  /** Fetches what other devices sent this one, and does whatever that asks for. */
  sync(): Promise<void> {
    return this.exclusive(async () => {
      let ack: string[] = [];
      // A page that just opened doesn't know what changed while it was closed
      if (!this.token) await this.machine.markAllTrackedUsersAsDirty();
      for (;;) {
        const answer = await this.options.transport.sync(this.token, ack);
        const { events } = answer;
        await this.meet(events);
        await this.machine.receiveSyncChanges(
          JSON.stringify(events.map((e) => e.event)),
          new this.lib.DeviceLists(answer.changed.map((id) => this.user(id))),
          new Map([["signed_curve25519", answer.oneTimeKeys]]),
          new Set(answer.unusedFallback ? ["signed_curve25519"] : []),
          this.trust,
        );
        this.token = answer.token;
        // Told to the server only now that the library has stored them
        ack = events.map((e) => e.id);
        if (!answer.more && ack.length === 0) break;
      }
      await this.flush();
    });
  }

  /** Looks up senders this device hasn't met: keys only count from a known identity. */
  private async meet(events: ToDeviceEvent[]): Promise<void> {
    const tracked = await this.tracked();
    const strangers = new Set(events.map((e) => e.event.sender).filter((id) => !tracked.has(id)));
    if (strangers.size > 0) await this.refreshPeople([...strangers].map(plainId));
  }

  private async tracked(): Promise<Set<string>> {
    return new Set([...(await this.machine.trackedUsers())].map((user) => user.toString()));
  }

  private async refreshPeople(userIds: string[]): Promise<void> {
    await this.machine.updateTrackedUsers(userIds.map((id) => this.user(id)));
    const request = this.machine.queryKeysForUsers(userIds.map((id) => this.user(id)));
    const answer = await this.options.transport.queryKeys(userIds);
    await this.machine.markRequestAsSent(request.id, request.type, answer);
  }

  /** Makes sure this device has these people's keys; `again` asks even if it does. */
  private async know(userIds: string[], again = false): Promise<void> {
    const tracked = await this.tracked();
    const missing = [...new Set(userIds)].filter((id) => !tracked.has(mxid(id)));
    if (again) await this.refreshPeople([...new Set(userIds)]);
    else if (missing.length === 0) return;
    else await this.machine.updateTrackedUsers(missing.map((id) => this.user(id)));
    // Asks for everyone who's new, all at once. Until that's done the library holds up
    // every question about them for two seconds
    await this.flush();
  }

  /** Gives everyone's devices the key the next messages in this chat are encrypted with. */
  private async share(chatId: string, userIds: string[]): Promise<void> {
    const people = () => userIds.map((id) => this.user(id));
    const claim = await this.machine.getMissingSessions(people());
    if (claim) {
      const answer = await this.options.transport.claimKeys(claim.body);
      await this.machine.markRequestAsSent(claim.id, claim.type, answer);
    }
    const settings = new this.lib.EncryptionSettings();
    // Only devices their owner signed: the server can't slip one in
    settings.sharingStrategy = this.lib.CollectStrategy.identityBasedStrategy();
    const requests = await this.machine.shareRoomKey(
      new this.lib.RoomId(room(chatId)),
      people(),
      settings,
    );
    for (const request of requests) {
      await this.sendToDevice(request.event_type, request.txn_id, request.body);
      await this.machine.markRequestAsSent(request.id, request.type, "{}");
    }
  }

  // ─── Messages ───────────────────────────────────────────────────────────────

  /** Encrypts for all of the other person's devices and your own. */
  encrypt(
    chatId: string,
    peerId: string,
    clientId: string,
    content: Readable,
  ): Promise<Envelope> {
    return this.exclusive(async () => {
      const { userId } = this.options;
      if (!(await this.tracked()).has(mxid(peerId))) await this.refreshPeople([userId, peerId]);
      await this.flush();

      if ((await this.signedDevices(peerId)).length === 0) {
        // Perhaps they've only just set up: ask once more before giving up
        await this.refreshPeople([peerId]);
        if ((await this.signedDevices(peerId)).length === 0) throw new PeerUnavailableError("no-device");
      }
      if ((await this.other(peerId))?.hasVerificationViolation()) {
        throw new PeerUnavailableError("changed");
      }

      await this.share(chatId, [userId, peerId]);
      const { body, commitment } = await sealPayload(clientId, content);
      const ciphertext = await this.machine.encryptRoomEvent(
        new this.lib.RoomId(room(chatId)),
        "c2v.message",
        body,
      );
      return { ciphertext, commitment };
    });
  }

  private async other(peerId: string): Promise<OtherUserIdentity | undefined> {
    return (await this.machine.getIdentity(this.user(peerId))) as OtherUserIdentity | undefined;
  }

  private async signedDevices(userId: string): Promise<string[]> {
    const devices = await this.machine.getUserDevices(this.user(userId));
    return devices
      .devices()
      .filter((d) => d.isCrossSignedByOwner())
      .map((d) => d.deviceId.toString());
  }

  private open(chatId: string, id: string, senderId: string, ciphertext: string) {
    const event = {
      type: "m.room.encrypted",
      room_id: room(chatId),
      event_id: `$${id}`,
      sender: mxid(senderId),
      origin_server_ts: 1,
      content: JSON.parse(ciphertext),
    };
    return this.machine.decryptRoomEvent(
      JSON.stringify(event),
      new this.lib.RoomId(room(chatId)),
      this.trust,
    );
  }

  async decrypt(message: SealedMessage): Promise<Opened> {
    // A message shown a second time under another id is a replay (since this page opened)
    const once = `${message.chatId}|${message.senderId}|${message.clientId}`;
    const shownAs = this.shown.get(once);
    if (shownAs && shownAs !== message.id) return { status: "failed", reason: "tampered" };
    try {
      const { chatId, id, senderId, ciphertext } = message;
      const opened = await this.open(chatId, id, senderId, ciphertext);
      const { type, content } = JSON.parse(opened.event);
      const read = type === "c2v.message" ? await openPayload(content, message) : null;
      if (!read) return { status: "failed", reason: "tampered" };
      this.shown.set(once, message.id);
      const { color } = opened.shieldState(false);
      return {
        status: "open",
        ...read,
        senderKnown: color === this.lib.ShieldColor.None,
      };
    } catch (error) {
      const { DecryptionErrorCode: Code } = this.lib;
      const code = (error as { code?: number }).code;
      if (
        code === Code.MissingRoomKey ||
        code === Code.UnknownMessageIndex ||
        code === Code.UnknownSenderDevice
      ) {
        return { status: "waiting" };
      }
      if (
        code === Code.SenderIdentityVerificationViolation ||
        code === Code.UnsignedSenderDevice ||
        code === Code.MismatchedSender ||
        code === Code.MismatchedIdentityKeys
      ) {
        return { status: "failed", reason: "sender" };
      }
      return { status: "failed", reason: "broken" };
    }
  }

  // ─── Photos ─────────────────────────────────────────────────────────────────

  encryptFile(data: Uint8Array): { data: Bytes; info: string } {
    return sealFile(this.lib, data);
  }

  // ─── Who you're talking to ──────────────────────────────────────────────────

  async safety(peerId: string): Promise<PeerSafety> {
    const { userId } = this.options;
    let theirs = await this.other(peerId);
    if (!theirs) {
      await this.exclusive(() => this.know([userId, peerId], true));
      theirs = await this.other(peerId);
    }
    const mine = await this.machine.getIdentity(this.user(userId));
    if (!theirs || !mine) return { number: null, verified: false, changed: false, blocked: false };
    return {
      number: await safetyNumber(
        { id: userId, key: masterKeyOf(mine.masterKey) },
        { id: peerId, key: masterKeyOf(theirs.masterKey) },
      ),
      verified: theirs.isVerified(),
      changed: theirs.identityNeedsUserApproval(),
      blocked: theirs.hasVerificationViolation(),
    };
  }

  /** You compared the numbers and they match. Signed, so your other devices know too. */
  async verifyPeer(peerId: string): Promise<void> {
    await this.exclusive(async () => {
      const theirs = await this.other(peerId);
      if (!theirs) throw new Error("They have no identity to verify");
      await this.options.transport.uploadSignatures((await theirs.verify()).body);
      await this.refreshPeople([peerId]);
    });
  }

  /** You've seen that their number changed and want to go on without verifying it. */
  async acceptPeer(peerId: string): Promise<void> {
    await this.exclusive(async () => {
      const theirs = await this.other(peerId);
      if (theirs?.hasVerificationViolation()) await theirs.withdrawVerification();
      await (await this.other(peerId))?.pinCurrentMasterKey();
    });
  }

  /** Whether the server's idea of your identity is still the one this device holds. */
  async holdsIdentity(masterKey: string | null): Promise<boolean> {
    const status = await this.machine.crossSigningStatus();
    if (!masterKey || !status.hasMaster || !status.hasSelfSigning) return false;
    const mine = await this.machine.getIdentity(this.user(this.options.userId));
    return !!mine && masterKeyOf(mine.masterKey) === masterKeyOf(masterKey);
  }
}

const sealFile = (lib: CryptoLib, data: Uint8Array): { data: Bytes; info: string } => {
  const sealed = lib.Attachment.encrypt(data);
  return {
    data: new Uint8Array(sealed.encryptedData) as Bytes,
    info: sealed.mediaEncryptionInfo!,
  };
};

/** Encrypts a file with its own key. `info` opens it and belongs inside a message. */
export const encryptFile = async (data: Uint8Array) => sealFile(await loadCrypto(), data);

/** Opens a photo. Also used without an engine, by admins looking at a reported one. */
export async function decryptFile(data: Uint8Array, info: string): Promise<Bytes> {
  const lib = await loadCrypto();
  return new Uint8Array(
    lib.Attachment.decrypt(new lib.EncryptedAttachment(data, info)),
  ) as Bytes;
}

/** The base64 key inside a signed master key object. */
export const masterKeyOf = (signed: string): string =>
  Object.values(JSON.parse(signed).keys as Record<string, string>)[0];

/**
 * The number two people compare, made the way Signal makes its own: each side's id and
 * identity key hashed 5200 times, 30 digits each, in an order both agree on.
 */
export async function safetyNumber(
  a: { id: string; key: string },
  b: { id: string; key: string },
): Promise<string> {
  const half = async ({ id, key }: { id: string; key: string }) => {
    const suffix = utf8(`${key}|${id}`);
    let hash: Bytes = utf8("c2v-safety-1|");
    for (let i = 0; i < 5200; i++) {
      const input = new Uint8Array(hash.length + suffix.length);
      input.set(hash);
      input.set(suffix, hash.length);
      hash = new Uint8Array(await crypto.subtle.digest("SHA-512", input));
    }
    let digits = "";
    for (let i = 0; i < 30; i += 5) {
      const chunk = hash.subarray(i, i + 5).reduce((n, byte) => n * 256 + byte, 0);
      digits += String(chunk % 100000).padStart(5, "0");
    }
    return digits;
  };
  return (await Promise.all([half(a), half(b)])).sort().join("");
}

