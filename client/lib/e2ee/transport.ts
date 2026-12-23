import type { RosterEntry } from "./roster";

/** What the engine needs from the server. All of it is public keys or ciphertext. */
export interface CryptoAccount {
  /** Whether this account has encrypted chats set up */
  enabled: boolean;
  /** Identity (master) public key, to notice when it was replaced on another device */
  masterKey: string | null;
  /** Private identity keys, sealed with the recovery phrase */
  sealed: string | null;
  backup: { version: string; publicKey: string } | null;
  /** Whether the server still knows the device that was asked about */
  device: "none" | "known" | "unknown";
  /** When the spare device was last replaced */
  spareAt: string | null;
  /** Signed in (or confirmed it's you) recently enough to start over or change the phrase */
  fresh: boolean;
}

export interface ToDeviceEvent {
  id: string;
  event: { type: string; sender: string; content: unknown };
}

export interface SyncAnswer {
  events: ToDeviceEvent[];
  more: boolean;
  /** Pass back next time: people whose devices changed after this are listed again */
  token: string;
  changed: string[];
  oneTimeKeys: number;
  unusedFallback: boolean;
}

export interface BackedUpKey {
  room: string;
  session: string;
  data: {
    first_message_index: number;
    session_data: { ephemeral: string; mac: string; ciphertext: string };
  };
}

export interface SetupBody {
  keys: { master: string; selfSigning: string; userSigning: string };
  sealed: string;
  backupKey: string;
  /** Replaces an identity that's already there. Everyone you talk to is told. */
  replace: boolean;
}

export interface Transport {
  account(deviceId: string | null): Promise<CryptoAccount>;
  setup(body: SetupBody): Promise<{ backupVersion: string }>;
  changeRecovery(body: { sealed: string; backupKey: string }): Promise<{ backupVersion: string }>;
  uploadKeys(deviceId: string, body: string): Promise<{ oneTimeKeys: number }>;
  /** Matrix-shaped answers, handed straight to the library */
  queryKeys(users: string[]): Promise<string>;
  claimKeys(body: string): Promise<string>;
  uploadSignatures(body: string): Promise<void>;
  sendToDevice(id: string, type: string, body: string): Promise<void>;
  sync(token: string | null, ack: string[]): Promise<SyncAnswer>;
  putBackup(version: string, body: string): Promise<void>;
  getBackup(
    version: string,
    cursor: string | null,
  ): Promise<{ keys: BackedUpKey[]; next: string | null }>;
  putSpare(body: string): Promise<void>;
  getSpare(): Promise<{ deviceId: string; data: string } | null>;
  spareEvents(
    deviceId: string,
    cursor: string | null,
  ): Promise<{ events: ToDeviceEvent[]; next: string | null }>;
  removeDevice(): Promise<void>;
  /** A group's signed member lists: the current one, or all from `since` on, oldest first */
  roster(chatId: string, since: number | null): Promise<RosterEntry[]>;
}
