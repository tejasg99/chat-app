import { E2eeEngine, PeerUnavailableError, type Envelope, type Opened } from "./engine";
import type { PeerSafety, SealedMessage } from "./engine";
import {
  GroupError,
  type GroupChange,
  type GroupProfile,
  type GroupRef,
  type GroupView,
  type SealedProfile,
  type SignedRoster,
} from "./groups";
import type { Readable } from "./payload";
import { recoveryKeys } from "./recovery";
import type { CryptoAccount, Transport } from "./transport";
import { forgetDevice, groupNotes, loadDevice, prepareDevice } from "./vault";

/**
 * Encryption for the whole browser. The library's database can't be used by two tabs at
 * once, so one tab holds a lock and runs the engine; the others ask it over a
 * BroadcastChannel. When that tab closes, the next one in line takes over.
 */
export type EncryptionStatus =
  /** Not known yet */
  | "starting"
  /** This browser can't do it (no secure context, or an old browser) */
  | "unsupported"
  /** Not set up on this account */
  | "off"
  /** Set up, but this browser needs the recovery phrase */
  | "locked"
  | "ready"
  /** The server couldn't be reached; tried again on reconnect */
  | "error";

export interface EncryptionState {
  status: EncryptionStatus;
  /** The phrase was changed on another device: this one can't back up until it's entered */
  needsPhrase: boolean;
}

export class EncryptionError extends Error {
  constructor(
    message: string,
    /** "no-device", "changed", a GroupError's, or the API's own such as "reauth_required" */
    readonly code: string = "failed",
  ) {
    super(message);
    this.name = "EncryptionError";
  }
}

/** What any tab can ask for. */
export interface Actions {
  encrypt(chatId: string, peerId: string, clientId: string, content: Readable): Envelope;
  decrypt(message: SealedMessage): Opened;
  safety(peerId: string): PeerSafety;
  verifyPeer(peerId: string): void;
  acceptPeer(peerId: string): void;
  /** An encrypted group: its name, and whether its member list checks out */
  group(ref: GroupRef): GroupView;
  encryptGroup(ref: GroupRef, clientId: string, content: Readable): Envelope & { epoch: number };
  /** The next member list, for the server to store with the change it's for */
  signGroup(ref: GroupRef, change: GroupChange): SignedRoster;
  /** Go on with a member list this device couldn't check */
  acceptGroup(ref: GroupRef): void;
  /** The name and photo of a group you're only invited to */
  openGroupProfile(chatId: string, profile: SealedProfile): GroupProfile | null;
  setup(phrase: string, replace: boolean): void;
  /** False: that's a phrase, but not this account's */
  unlock(phrase: string): boolean;
  changePhrase(phrase: string): void;
  /** Whether a change that needs a fresh sign-in would go through now */
  isFresh(): boolean;
  /** Fetches what's waiting; resolves once it's in */
  sync(): void;
  /** Saves new message keys to the backup */
  backUp(): void;
}
type Method = keyof Actions;
type Args<M extends Method> = Parameters<Actions[M]>;
type Result<M extends Method> = ReturnType<Actions[M]>;

type Post =
  | { kind: "hello" }
  | { kind: "leader" }
  | { kind: "state"; state: EncryptionState }
  | { kind: "changed" }
  | { kind: "call"; id: string; method: Method; args: unknown[] }
  | { kind: "answer"; id: string; value?: unknown; error?: { message: string; code: string } };

interface Pending {
  method: Method;
  args: unknown[];
  resolve: (value: never) => void;
  reject: (error: EncryptionError) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface ServiceOptions {
  userId: string;
  transport: Transport;
  onState: (state: EncryptionState) => void;
  /** Keys or identities changed: what couldn't be read may be readable now */
  onChange: () => void;
  /** Turns a failed call into words for the person */
  describe?: (error: unknown) => { message: string; code?: string };
}

const CALL_TIMEOUT_MS = 30_000;
/** These may have a long history to go through */
const LONG_TIMEOUT_MS = 5 * 60_000;
const LONG: Method[] = ["setup", "unlock", "changePhrase"];
const BACKUP_DELAY_MS = 2_000;
const RENEW_SPARE_MS = 7 * 24 * 60 * 60 * 1000;

export const encryptionSupported = (): boolean =>
  !!globalThis.crypto?.subtle &&
  typeof indexedDB !== "undefined" &&
  typeof BroadcastChannel !== "undefined" &&
  typeof WebAssembly !== "undefined" &&
  !!globalThis.navigator?.locks;

const statusOf = (error: unknown): number | undefined =>
  (error as { response?: { status?: number } })?.response?.status;

export class EncryptionService {
  private state: EncryptionState = { status: "starting", needsPhrase: false };
  private readonly channel: BroadcastChannel;
  private readonly waiting = new Map<string, Pending>();
  private readonly aborter = new AbortController();
  /** Read when this tab takes the lead: the one before it may have written since */
  private notes: ReturnType<typeof groupNotes> | undefined;
  private release: () => void = () => {};
  private leader = false;
  private stopped = false;
  private engine: E2eeEngine | null = null;
  /** Opening (or reopening) the engine; calls wait for it */
  private opening: Promise<void> = Promise.resolve();
  /** A new device is being added; it syncs when it's done */
  private joining = false;
  private syncing: Promise<void> | null = null;
  private syncAgain = false;
  private backupTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: ServiceOptions) {
    const name = `chat2vent-e2ee-${options.userId}`;
    this.channel = new BroadcastChannel(name);
    this.channel.onmessage = (event: MessageEvent<Post>) => void this.receive(event.data);
    this.post({ kind: "hello" });
    navigator.locks
      .request(name, { signal: this.aborter.signal }, () => this.lead())
      .catch(() => {}); // Stopped while waiting in line
  }

  /** Resolves when this tab gives the lock up. */
  private async lead(): Promise<void> {
    if (this.stopped) return;
    const over = new Promise<void>((resolve) => (this.release = resolve));
    this.leader = true;
    this.notes = groupNotes(this.options.userId);
    this.reopen();
    this.post({ kind: "leader" });
    for (const [id, call] of [...this.waiting]) {
      this.waiting.delete(id);
      clearTimeout(call.timer);
      this.run(call.method, call.args).then(
        (value) => call.resolve(value as never),
        (error) => call.reject(this.explain(error)),
      );
    }
    await over;
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.aborter.abort();
    clearTimeout(this.backupTimer);
    this.channel.close();
    for (const call of this.waiting.values()) {
      clearTimeout(call.timer);
      call.reject(new EncryptionError("Signed out"));
    }
    this.waiting.clear();
    await this.opening.catch(() => {});
    this.closeEngine();
    this.release();
  }

  // ─── Between tabs ───────────────────────────────────────────────────────────

  private post(message: Post): void {
    if (!this.stopped) this.channel.postMessage(message);
  }

  private async receive(message: Post): Promise<void> {
    if (this.leader) {
      if (message.kind === "hello") this.post({ kind: "state", state: this.state });
      if (message.kind === "call") {
        const { id, method, args } = message;
        try {
          this.post({ kind: "answer", id, value: await this.run(method, args) });
        } catch (error) {
          const { message, code } = this.explain(error);
          this.post({ kind: "answer", id, error: { message, code } });
        }
      }
      return;
    }
    if (message.kind === "state") this.show(message.state);
    if (message.kind === "changed") this.options.onChange();
    if (message.kind === "leader") {
      // The tab that was asked has gone: ask the new one
      for (const [id, { method, args }] of this.waiting) this.post({ kind: "call", id, method, args });
    }
    if (message.kind === "answer") {
      const call = this.waiting.get(message.id);
      if (!call) return;
      this.waiting.delete(message.id);
      clearTimeout(call.timer);
      if (message.error) {
        call.reject(new EncryptionError(message.error.message, message.error.code));
      } else call.resolve(message.value as never);
    }
  }

  private show(state: EncryptionState): void {
    if (this.stopped) return;
    this.state = state;
    this.options.onState(state);
  }

  private setState(status: EncryptionStatus, needsPhrase = false): void {
    this.show({ status, needsPhrase });
    this.post({ kind: "state", state: this.state });
  }

  private changed = (): void => {
    if (this.stopped) return;
    this.options.onChange();
    this.post({ kind: "changed" });
  };

  private explain(error: unknown): EncryptionError {
    if (error instanceof EncryptionError) return error;
    if (error instanceof PeerUnavailableError) {
      return new EncryptionError(error.message, error.reason);
    }
    if (error instanceof GroupError) return new EncryptionError(error.message, error.code);
    const said = this.options.describe?.(error);
    return new EncryptionError(said?.message ?? "Encryption failed. Try again", said?.code);
  }

  call<M extends Method>(method: M, ...args: Args<M>): Promise<Result<M>> {
    if (this.stopped) return Promise.reject(new EncryptionError("Signed out"));
    if (this.leader) {
      return this.run(method, args).catch((error) => {
        throw this.explain(error);
      }) as Promise<Result<M>>;
    }
    return new Promise((resolve, reject) => {
      const id = `${Date.now()}-${Math.random()}`;
      const timer = setTimeout(
        () => {
          this.waiting.delete(id);
          reject(new EncryptionError("Encryption is busy in another tab. Try again"));
        },
        LONG.includes(method) ? LONG_TIMEOUT_MS : CALL_TIMEOUT_MS,
      );
      this.waiting.set(id, { method, args, resolve, reject, timer });
      this.post({ kind: "call", id, method, args });
    });
  }

  // ─── The leading tab ────────────────────────────────────────────────────────

  /** Something may be waiting on the server: a socket nudge, or a new connection. */
  poke(): void {
    // Setting up makes the server nudge this browser too, before its new device is saved
    if (!this.leader || this.stopped || this.joining) return;
    if (this.engine) this.sync().catch(() => {});
    else if (this.state.status !== "starting") this.reopen();
  }

  private reopen(): Promise<void> {
    this.opening = this.opening.catch(() => {}).then(() => this.openDevice());
    return this.opening;
  }

  private closeEngine(): void {
    this.engine?.close();
    this.engine = null;
  }

  private use(engine: E2eeEngine): void {
    this.engine = engine;
    engine.onKeys = () => {
      this.changed();
      this.backUpSoon();
    };
    engine.onIdentity = this.changed;
  }

  private async openDevice(): Promise<void> {
    if (this.stopped) return;
    const { userId, transport } = this.options;
    this.closeEngine();
    try {
      const device = await loadDevice(userId);
      const account = await transport.account(device?.deviceId ?? null);
      if (!device || !account.enabled || account.device !== "known") {
        // Signed out, removed, or replaced from elsewhere: what's here is of no use now
        if (device) await forgetDevice(userId);
        return this.setState(account.enabled ? "locked" : "off");
      }
      const engine = await E2eeEngine.open({ userId, transport, notes: this.notes, ...device });
      if (!(await engine.holdsIdentity(account.masterKey))) {
        engine.close();
        await forgetDevice(userId);
        return this.setState("locked");
      }
      this.use(engine);
      await engine.sync();
      const knows = await engine.knowsBackup(account);
      this.setState("ready", !knows);
      this.changed();
      if (knows) {
        this.backUpSoon();
        const age = Date.now() - Date.parse(account.spareAt ?? "1970-01-01");
        if (age > RENEW_SPARE_MS) await engine.renewSpare().catch(() => {});
      }
    } catch (error) {
      console.warn("Encrypted chats couldn't start", error);
      this.closeEngine();
      this.setState("error");
    }
  }

  private sync(): Promise<void> {
    if (this.syncing) {
      // Asked again while one runs: what's new may have missed it
      this.syncAgain = true;
      return this.syncing;
    }
    const { engine } = this;
    if (!engine) return Promise.resolve();
    this.syncing = (async () => {
      do {
        this.syncAgain = false;
        await engine.sync();
      } while (this.syncAgain && !this.stopped);
      this.changed();
    })()
      .catch((error) => {
        // This device isn't on the account any more: signed out or replaced elsewhere
        if (statusOf(error) === 404 && !this.joining) void this.reopen();
        throw error;
      })
      .finally(() => (this.syncing = null));
    return this.syncing;
  }

  private backUpSoon(): void {
    clearTimeout(this.backupTimer);
    this.backupTimer = setTimeout(() => void this.backUp().catch(() => {}), BACKUP_DELAY_MS);
  }

  private async backUp(): Promise<void> {
    const { engine } = this;
    if (!engine || this.state.needsPhrase) return;
    try {
      await engine.backUp();
    } catch (error) {
      if (statusOf(error) === 409) this.setState("ready", true);
      throw error;
    }
  }

  private async run(method: Method, args: unknown[]): Promise<unknown> {
    await this.opening.catch(() => {});
    if (this.stopped) throw new EncryptionError("Signed out");
    const { transport } = this.options;
    if (method === "setup") return this.setUp(...(args as Args<"setup">));
    if (method === "unlock") return this.unlock(...(args as Args<"unlock">));
    if (method === "isFresh") return (await transport.account(null)).fresh;
    if (method === "sync") return this.sync();
    if (method === "backUp") return this.backUp();

    const { engine } = this;
    if (!engine) {
      throw new EncryptionError("Unlock encrypted chats in Settings first", "locked");
    }
    switch (method) {
      case "encrypt": {
        const envelope = await engine.encrypt(...(args as Args<"encrypt">));
        this.backUpSoon();
        return envelope;
      }
      case "decrypt":
        return engine.decrypt(...(args as Args<"decrypt">));
      case "safety":
        return engine.safety(...(args as Args<"safety">));
      case "verifyPeer":
        await engine.verifyPeer(...(args as Args<"verifyPeer">));
        return this.changed();
      case "acceptPeer":
        await engine.acceptPeer(...(args as Args<"acceptPeer">));
        return this.changed();
      case "group":
        return engine.groups.view(...(args as Args<"group">));
      case "encryptGroup": {
        const envelope = await engine.groups.encrypt(...(args as Args<"encryptGroup">));
        this.backUpSoon();
        return envelope;
      }
      case "signGroup": {
        const signed = await engine.groups.sign(...(args as Args<"signGroup">));
        this.backUpSoon(); // The key of the group's name
        return signed;
      }
      case "acceptGroup":
        await engine.groups.accept(...(args as Args<"acceptGroup">));
        return this.changed();
      case "openGroupProfile":
        return engine.groups.openProfile(...(args as Args<"openGroupProfile">));
      case "changePhrase": {
        const [phrase] = args as Args<"changePhrase">;
        await engine.changeRecovery(await recoveryKeys(phrase, this.options.userId));
        return this.setState("ready");
      }
    }
  }

  /**
   * Runs `join` on a new device, and makes it this browser's only if that worked. Until
   * then the old one keeps going.
   */
  private async withNewDevice(join: (engine: E2eeEngine) => Promise<boolean>): Promise<boolean> {
    if (this.joining) throw new EncryptionError("This is already under way");
    this.joining = true;
    try {
      return await this.addDevice(join);
    } finally {
      this.joining = false;
    }
  }

  private async addDevice(join: (engine: E2eeEngine) => Promise<boolean>): Promise<boolean> {
    const { userId, transport } = this.options;
    const device = await prepareDevice(userId);
    const engine = await E2eeEngine.open({ userId, transport, notes: this.notes, ...device });
    let joined = false;
    try {
      joined = await join(engine);
    } finally {
      if (!joined) {
        engine.close();
        await device.discard();
      }
    }
    if (!joined) return false;
    this.closeEngine();
    this.use(engine);
    await device.keep();
    this.setState("ready");
    await this.sync().catch(() => {});
    this.backUpSoon();
    return true;
  }

  private async setUp(phrase: string, replace: boolean): Promise<void> {
    const keys = await recoveryKeys(phrase, this.options.userId);
    await this.withNewDevice(async (engine) => {
      await engine.setup(keys, replace);
      return true;
    });
  }

  private async unlock(phrase: string): Promise<boolean> {
    const { userId, transport } = this.options;
    const keys = await recoveryKeys(phrase, userId);
    const account: CryptoAccount = await transport.account(null);
    if (this.engine && this.state.needsPhrase) {
      const ok = await this.engine.adoptRecovery(keys, account);
      if (ok) this.setState("ready");
      return ok;
    }
    return this.withNewDevice((engine) => engine.unlock(keys, account));
  }
}
