import { newDeviceId } from "./engine";
import { fromBase64, toBase64, type Bytes } from "./bytes";

/**
 * Where this browser keeps its encryption device between visits.
 *
 * The library encrypts its own IndexedDB database with a random 32-byte key. That key is
 * stored here, wrapped by an AES-GCM key the browser won't let any script export. So a
 * copy of the disk or of the databases' contents doesn't give the keys away. A script
 * running in this page could still use them, which is what the strict CSP is for.
 */
const DATABASE = "chat2vent-e2ee";
const DEVICES = "devices";

interface DeviceRecord {
  userId: string;
  deviceId: string;
  storeName: string;
  wrapKey: CryptoKey;
  iv: string;
  wrapped: string;
}

export interface VaultDevice {
  deviceId: string;
  store: { name: string; key: Bytes };
}

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

async function withDevices<T>(
  mode: IDBTransactionMode,
  work: (devices: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const open = indexedDB.open(DATABASE, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(DEVICES, { keyPath: "userId" });
  const db = await done(open);
  try {
    return await done(work(db.transaction(DEVICES, mode).objectStore(DEVICES)));
  } finally {
    db.close();
  }
}

/** Deletes a device's databases. Waits a moment at most: another tab may have them open. */
export async function dropStore(name: string): Promise<void> {
  const known = [`${name}::matrix-sdk-crypto`, `${name}::matrix-sdk-crypto-meta`];
  const listed = (await indexedDB.databases?.())?.map((d) => d.name ?? "") ?? [];
  const names = new Set([...known, ...listed.filter((n) => n.startsWith(`${name}::`))]);
  const deleted = [...names].map(
    (n) =>
      new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(n);
        request.onsuccess = request.onerror = () => resolve();
      }),
  );
  await Promise.race([Promise.all(deleted), new Promise((r) => setTimeout(r, 2000))]);
}

export interface PreparedDevice extends VaultDevice {
  /** Makes this the user's device here, and deletes the one before it */
  keep(): Promise<void>;
  /** It didn't work out: leaves no trace of it */
  discard(): Promise<void>;
}

/** A new device that isn't this browser's until it's kept. */
export async function prepareDevice(userId: string): Promise<PreparedDevice> {
  const deviceId = newDeviceId();
  const storeName = `chat2vent-e2ee-${userId}-${deviceId}`;
  const key = crypto.getRandomValues(new Uint8Array(32)) as Bytes;
  const wrapKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrapKey, key);
  const record: DeviceRecord = {
    userId,
    deviceId,
    storeName,
    wrapKey,
    iv: toBase64(iv),
    wrapped: toBase64(new Uint8Array(wrapped)),
  };
  return {
    deviceId,
    store: { name: storeName, key },
    keep: async () => {
      const old = await find(userId);
      await withDevices("readwrite", (devices) => devices.put(record));
      if (old) await dropStore(old.storeName);
    },
    discard: () => dropStore(storeName),
  };
}

const find = (userId: string): Promise<DeviceRecord | undefined> =>
  withDevices("readonly", (devices) => devices.get(userId) as IDBRequest<DeviceRecord | undefined>);

/** This browser's device for the user, if it has one that can still be opened. */
export async function loadDevice(userId: string): Promise<VaultDevice | null> {
  const record = await find(userId);
  if (!record) return null;
  try {
    const key = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(record.iv) },
      record.wrapKey,
      fromBase64(record.wrapped),
    );
    return {
      deviceId: record.deviceId,
      store: { name: record.storeName, key: new Uint8Array(key) },
    };
  } catch {
    return null;
  }
}

// ─── What this browser knows about groups ─────────────────────────────────────

const notesKey = (userId: string) => `chat2vent:groups:${userId}`;

/**
 * Which member list of each group this browser last checked (groups.ts). Not secret. It
 * outlives the device, so a server can't get an old list accepted by signing it out.
 */
export function groupNotes(userId: string) {
  // Kept here too, for when storage is blocked or full
  const notes = new Map<string, string>();
  try {
    const stored = JSON.parse(localStorage.getItem(notesKey(userId)) ?? "{}") as object;
    for (const [id, note] of Object.entries(stored)) notes.set(id, String(note));
  } catch {
    // None, or unreadable
  }
  return {
    read: (chatId: string): string | null => notes.get(chatId) ?? null,
    write: (chatId: string, note: string | null): void => {
      if (notes.get(chatId) === (note ?? undefined)) return;
      if (note === null) notes.delete(chatId);
      else notes.set(chatId, note);
      try {
        localStorage.setItem(notesKey(userId), JSON.stringify(Object.fromEntries(notes)));
      } catch {
        // Still remembered until the tab closes
      }
    },
  };
}

export function forgetGroupNotes(userId: string): void {
  try {
    localStorage.removeItem(notesKey(userId));
  } catch {
    // Storage blocked: nothing was kept
  }
}

/** Forgets the user's device and everything it stored. */
export async function forgetDevice(userId: string): Promise<void> {
  const record = await find(userId);
  if (!record) return;
  await withDevices("readwrite", (devices) => devices.delete(userId));
  await dropStore(record.storeName);
}
