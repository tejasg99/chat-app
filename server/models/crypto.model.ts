import mongoose, { Schema, type Types } from "mongoose";

/*
 * What the server keeps for encrypted chats (M15, docs/encryption.md): public keys, and
 * things only their owner's devices can open. Nothing here decrypts a message.
 *
 * Keys and ciphertext arrive as JSON made by the encryption library. They're stored as
 * strings, so no client-chosen name ever becomes a field name in Mongo.
 */

// ─── Identity: one per account with encrypted chats set up ────────────────────
export interface ICryptoIdentity {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  /** Signed public keys (JSON) */
  master: string;
  selfSigning: string;
  userSigning: string;
  /** The private halves, encrypted with the recovery phrase on the device */
  sealed: string;
  /** Public key message keys are encrypted to before they're backed up */
  backupKey: string;
  backupVersion: number;
  /** Their devices or identity changed: people who talk to them look again */
  changedAt: Date;
}

const identitySchema = new Schema<ICryptoIdentity>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    master: { type: String, required: true },
    selfSigning: { type: String, required: true },
    userSigning: { type: String, required: true },
    sealed: { type: String, required: true },
    backupKey: { type: String, required: true },
    backupVersion: { type: Number, required: true },
    changedAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false },
);

// ─── Devices ──────────────────────────────────────────────────────────────────
export interface ICryptoDevice {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  deviceId: string;
  /** The sign-in it belongs to. The spare device has none. */
  session?: Types.ObjectId;
  /** Signed public keys (JSON) */
  keys: string;
  /** Handed out when the one-time keys have run out */
  fallback?: { id: string; key: string; used: boolean };
  /** Collects message keys while its owner is signed out everywhere. One per account. */
  spare: boolean;
  /** The spare's private part, encrypted with the recovery phrase */
  spareData?: string;
  /**
   * Doesn't hold up encrypted groups: its app can handle them, or it hasn't been used for
   * so long that nobody should wait for it (cryptoDevice.service.ts)
   */
  groups?: boolean;
  lastSeenAt: Date;
  createdAt: Date;
}

const deviceSchema = new Schema<ICryptoDevice>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    deviceId: { type: String, required: true },
    session: { type: Schema.Types.ObjectId, ref: "Session" },
    keys: { type: String, required: true },
    fallback: {
      type: new Schema({ id: String, key: String, used: Boolean }, { _id: false }),
      default: undefined,
    },
    spare: { type: Boolean, default: false },
    spareData: { type: String },
    groups: { type: Boolean },
    lastSeenAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false },
);
deviceSchema.index({ user: 1, deviceId: 1 }, { unique: true });
deviceSchema.index({ session: 1 }, { sparse: true });
deviceSchema.index({ lastSeenAt: 1 });

// ─── One-time keys: each starts one conversation between two devices ──────────
export interface ICryptoOneTimeKey {
  user: Types.ObjectId;
  deviceId: string;
  keyId: string;
  key: string;
}

const oneTimeKeySchema = new Schema<ICryptoOneTimeKey>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    deviceId: { type: String, required: true },
    keyId: { type: String, required: true },
    key: { type: String, required: true },
  },
  { versionKey: false },
);
oneTimeKeySchema.index({ user: 1, deviceId: 1, keyId: 1 }, { unique: true });

// ─── Events waiting for a device: message keys, encrypted to that device ──────
export interface ICryptoEvent {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  deviceId: string;
  sender: Types.ObjectId;
  type: string;
  content: string;
  createdAt: Date;
}

const eventSchema = new Schema<ICryptoEvent>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    deviceId: { type: String, required: true },
    sender: { type: Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, required: true },
    content: { type: String, required: true },
    createdAt: { type: Date, default: Date.now },
  },
  { versionKey: false },
);
eventSchema.index({ user: 1, deviceId: 1, _id: 1 });
// As long as a device may stay away (services/cryptoDevice.service.ts)
eventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

// ─── "I compared the numbers": a signature on someone's identity ──────────────
export interface ICryptoTrust {
  signer: Types.ObjectId;
  target: Types.ObjectId;
  /** JSON. Given only to the signer: who verified whom is nobody else's business. */
  signatures: string;
}

const trustSchema = new Schema<ICryptoTrust>(
  {
    signer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    target: { type: Schema.Types.ObjectId, ref: "User", required: true },
    signatures: { type: String, required: true },
  },
  { versionKey: false },
);
trustSchema.index({ signer: 1, target: 1 }, { unique: true });

// ─── Backup of message keys, encrypted to the recovery phrase ─────────────────
export interface ICryptoBackupKey {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  version: number;
  chat: Types.ObjectId;
  sessionId: string;
  /** How far into the session the key starts: a lower one opens more messages */
  firstIndex: number;
  data: string;
}

const backupKeySchema = new Schema<ICryptoBackupKey>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    version: { type: Number, required: true },
    chat: { type: Schema.Types.ObjectId, ref: "Chat", required: true },
    sessionId: { type: String, required: true },
    firstIndex: { type: Number, required: true },
    data: { type: String, required: true },
  },
  { versionKey: false },
);
backupKeySchema.index({ user: 1, version: 1, chat: 1, sessionId: 1 }, { unique: true });

export const CryptoIdentity = mongoose.model<ICryptoIdentity>("CryptoIdentity", identitySchema);
export const CryptoDevice = mongoose.model<ICryptoDevice>("CryptoDevice", deviceSchema);
export const CryptoOneTimeKey = mongoose.model<ICryptoOneTimeKey>(
  "CryptoOneTimeKey",
  oneTimeKeySchema,
);
export const CryptoEvent = mongoose.model<ICryptoEvent>("CryptoEvent", eventSchema);
export const CryptoTrust = mongoose.model<ICryptoTrust>("CryptoTrust", trustSchema);
export const CryptoBackupKey = mongoose.model<ICryptoBackupKey>("CryptoBackupKey", backupKeySchema);

export const CRYPTO_MODELS = [
  CryptoIdentity,
  CryptoDevice,
  CryptoOneTimeKey,
  CryptoEvent,
  CryptoTrust,
  CryptoBackupKey,
];
