import type { RosterEntry } from "@/lib/e2ee/roster";
import type {
  BackedUpKey,
  CryptoAccount,
  SyncAnswer,
  ToDeviceEvent,
  Transport,
} from "@/lib/e2ee/transport";

/**
 * The server's side of encryption in memory, for tests of the client: it stores public
 * keys and ciphertext and hands them on, like server/services/crypto*.ts.
 * `seen` keeps everything it was ever sent, to prove that no message text is in there.
 */
type Json = Record<string, never> & Record<string, unknown>;
interface Device {
  keys: Json;
  oneTime: [string, unknown][];
  fallback: [string, unknown] | null;
  fallbackUsed: boolean;
  inbox: ToDeviceEvent[];
  spare?: string;
}
interface Account {
  setup?: { master: Json; selfSigning: Json; userSigning: Json };
  sealed: string | null;
  backup: {
    version: string;
    publicKey: string;
    keys: Map<string, BackedUpKey>;
  } | null;
  devices: Map<string, Device>;
  /** Signatures this user made on other people's master keys */
  trust: Map<string, Json>;
}

const mxid = (id: string) => `@${id}:c2v`;
const plain = (id: string) => id.slice(1, -4);

export class FakeCryptoServer {
  accounts = new Map<string, Account>();
  changes: string[] = [];
  seen: string[] = [];
  /** Tests set this to lose or reorder what devices send each other */
  deliver: (events: ToDeviceEvent[]) => ToDeviceEvent[] = (events) => events;
  /** Opening an account fails while this is set */
  offline = false;
  /** Signed member lists by chat. Tests may tamper with them. */
  rosters = new Map<string, RosterEntry[]>();
  private n = 0;

  /** Stores a group's next member list; only one of two for the same place gets in. */
  commit(chatId: string, { body, signature }: { body: string; signature: string }): number {
    this.seen.push(body);
    const lists = this.rosters.get(chatId) ?? [];
    const { epoch } = JSON.parse(body) as { epoch: number };
    if (epoch !== lists.length + 1) {
      throw Object.assign(new Error("roster_changed"), { response: { status: 409 } });
    }
    this.rosters.set(chatId, [...lists, { epoch, body, signature }]);
    return epoch;
  }

  account(userId: string): Account {
    if (!this.accounts.has(userId)) {
      this.accounts.set(userId, {
        sealed: null,
        backup: null,
        devices: new Map(),
        trust: new Map(),
      });
    }
    return this.accounts.get(userId)!;
  }

  private merge(target: Json, signatures: Json) {
    const all = (target.signatures ?? {}) as Record<string, object>;
    for (const [who, made] of Object.entries(signatures)) {
      all[who] = { ...all[who], ...(made as object) };
    }
    (target as Record<string, unknown>).signatures = all;
  }

  /** Without a device id it's a signed-in browser: its device is the last one it uploaded. */
  transport(userId: string, deviceId?: string): Transport {
    let mine = deviceId ?? "";
    const gone = (status: number, message: string) =>
      Object.assign(new Error(message), { response: { status } });
    const me = this.account(userId);
    const log = (value: unknown) => this.seen.push(JSON.stringify(value));
    const changed = (id = userId) => this.changes.push(id);

    const store = (id: string, body: Json, spare?: string) => {
      const device: Device = me.devices.get(id) ?? {
        keys: {} as Json,
        oneTime: [],
        fallback: null,
        fallbackUsed: false,
        inbox: [],
      };
      if (body.device_keys) device.keys = body.device_keys as Json;
      device.oneTime.push(
        ...Object.entries((body.one_time_keys ?? {}) as object),
      );
      const fallback = Object.entries((body.fallback_keys ?? {}) as object)[0];
      if (fallback) Object.assign(device, { fallback, fallbackUsed: false });
      if (spare !== undefined) device.spare = spare;
      me.devices.set(id, device);
      if (body.device_keys) changed();
      return device;
    };

    return {
      account: async (asked): Promise<CryptoAccount> => {
        if (this.offline) throw new Error("offline");
        if (!deviceId && asked && me.devices.has(asked)) mine = asked;
        return {
          enabled: !!me.setup,
          masterKey: me.setup ? JSON.stringify(me.setup.master) : null,
          sealed: me.sealed,
          backup: me.backup && {
            version: me.backup.version,
            publicKey: me.backup.publicKey,
          },
          device: !asked ? "none" : me.devices.has(asked) ? "known" : "unknown",
          spareAt: null,
          fresh: true,
        };
      },
      setup: async (body) => {
        log(body);
        if (body.replace) me.devices.clear();
        me.setup = {
          master: JSON.parse(body.keys.master),
          selfSigning: JSON.parse(body.keys.selfSigning),
          userSigning: JSON.parse(body.keys.userSigning),
        };
        me.sealed = body.sealed;
        me.backup = {
          version: `${++this.n}`,
          publicKey: body.backupKey,
          keys: new Map(),
        };
        changed();
        return { backupVersion: me.backup.version };
      },
      changeRecovery: async (body) => {
        log(body);
        me.sealed = body.sealed;
        me.backup = {
          version: `${++this.n}`,
          publicKey: body.backupKey,
          keys: new Map(),
        };
        return { backupVersion: me.backup.version };
      },
      uploadKeys: async (id, body) => {
        log(body);
        if (!deviceId) mine = id;
        return { oneTimeKeys: store(id, JSON.parse(body)).oneTime.length };
      },
      queryKeys: async (users) => {
        const out = {
          device_keys: {} as Record<string, object>,
          master_keys: {} as Record<string, unknown>,
          self_signing_keys: {} as Record<string, unknown>,
          user_signing_keys: {} as Record<string, unknown>,
          failures: {},
        };
        for (const id of users) {
          const them = this.account(id);
          out.device_keys[mxid(id)] = Object.fromEntries(
            [...them.devices].map(([d, device]) => [d, device.keys]),
          );
          if (!them.setup) continue;
          const master = structuredClone(them.setup.master);
          if (me.trust.has(id)) this.merge(master, me.trust.get(id)!);
          out.master_keys[mxid(id)] = master;
          out.self_signing_keys[mxid(id)] = them.setup.selfSigning;
          if (id === userId)
            out.user_signing_keys[mxid(id)] = them.setup.userSigning;
        }
        return JSON.stringify(out);
      },
      claimKeys: async (body) => {
        const wanted = JSON.parse(body).one_time_keys as Record<
          string,
          Record<string, string>
        >;
        const out: Record<string, Record<string, object>> = {};
        for (const [who, devices] of Object.entries(wanted)) {
          out[who] = {};
          for (const id of Object.keys(devices)) {
            const device = this.account(plain(who)).devices.get(id);
            const key = device?.oneTime.shift() ?? device?.fallback;
            if (key) out[who][id] = { [key[0]]: key[1] };
          }
        }
        return JSON.stringify({ one_time_keys: out, failures: {} });
      },
      uploadSignatures: async (body) => {
        log(body);
        for (const [who, targets] of Object.entries(JSON.parse(body)) as [
          string,
          Json,
        ][]) {
          const id = plain(who);
          for (const [key, value] of Object.entries(targets) as [
            string,
            Json,
          ][]) {
            const signatures = value.signatures as Json;
            if (id !== userId) me.trust.set(id, signatures);
            else if (me.devices.has(key))
              this.merge(me.devices.get(key)!.keys, signatures);
            else if (me.setup) this.merge(me.setup.master, signatures);
          }
        }
        changed();
      },
      sendToDevice: async (_id, type, body) => {
        log(body);
        for (const [who, devices] of Object.entries(JSON.parse(body)) as [
          string,
          Json,
        ][]) {
          for (const [id, content] of Object.entries(devices)) {
            this.account(plain(who))
              .devices.get(id)
              ?.inbox.push({
                id: `${++this.n}`,
                event: { type, sender: mxid(userId), content },
              });
          }
        }
      },
      sync: async (token, ack): Promise<SyncAnswer> => {
        const device = me.devices.get(mine);
        if (!device) throw gone(404, "unknown device");
        device.inbox = device.inbox.filter((e) => !ack.includes(e.id));
        const events = this.deliver(device.inbox);
        return {
          events,
          more: false,
          token: String(this.changes.length),
          changed: [...new Set(this.changes.slice(Number(token ?? 0)))],
          oneTimeKeys: device.oneTime.length,
          unusedFallback: !device.fallbackUsed && !!device.fallback,
        };
      },
      putBackup: async (version, body) => {
        log(body);
        if (me.backup?.version !== version)
          throw gone(409, "wrong backup version");
        const rooms = JSON.parse(body).rooms as Record<
          string,
          { sessions: Record<string, BackedUpKey["data"]> }
        >;
        for (const [room, { sessions }] of Object.entries(rooms)) {
          for (const [session, data] of Object.entries(sessions)) {
            me.backup.keys.set(`${room}|${session}`, { room, session, data });
          }
        }
      },
      getBackup: async () => ({
        keys: [...(me.backup?.keys.values() ?? [])],
        next: null,
      }),
      putSpare: async (body) => {
        log(body);
        const parsed = JSON.parse(body);
        for (const [id, device] of me.devices)
          if (device.spare) me.devices.delete(id);
        store(parsed.device_id, parsed, JSON.stringify(parsed.device_data));
      },
      getSpare: async () => {
        const spare = [...me.devices].find(([, d]) => d.spare);
        return spare ? { deviceId: spare[0], data: spare[1].spare! } : null;
      },
      spareEvents: async (id) => ({
        events: me.devices.get(id)?.inbox ?? [],
        next: null,
      }),
      roster: async (chatId, since) => {
        const lists = this.rosters.get(chatId) ?? [];
        return since ? lists.filter((l) => l.epoch >= since).slice(0, 100) : lists.slice(-1);
      },
      removeDevice: async () => {
        me.devices.delete(mine);
        changed();
      },
    };
  }
}
