import type { Types } from "mongoose";
import {
  CryptoBackupKey,
  CryptoDevice,
  CryptoEvent,
  CryptoIdentity,
  CryptoOneTimeKey,
  CryptoTrust,
  type ICryptoDevice,
  type ICryptoIdentity,
} from "../models/crypto.model.ts";

export const findIdentity = async (userId: string): Promise<ICryptoIdentity | null> =>
  CryptoIdentity.findOne({ user: userId }).lean<ICryptoIdentity>().exec();

/** The device a sign-in uses, which is the only one it may act for. */
export const findDeviceOfSession = async (
  userId: string,
  sessionId: string,
): Promise<ICryptoDevice | null> =>
  CryptoDevice.findOne({ user: userId, session: sessionId }).lean<ICryptoDevice>().exec();

export const findSpare = async (userId: string): Promise<ICryptoDevice | null> =>
  CryptoDevice.findOne({ user: userId, spare: true }).lean<ICryptoDevice>().exec();

type DeviceRef = Pick<ICryptoDevice, "user" | "deviceId">;

/** Devices with everything that was waiting for them. */
export const deleteDevices = async (devices: DeviceRef[]): Promise<void> => {
  if (devices.length === 0) return;
  const these = { $or: devices.map(({ user, deviceId }) => ({ user, deviceId })) };
  await CryptoDevice.deleteMany(these).exec();
  await Promise.all([
    CryptoOneTimeKey.deleteMany(these).exec(),
    CryptoEvent.deleteMany(these).exec(),
  ]);
};

export const findDevicesOfSessions = async (sessionIds: string[]): Promise<ICryptoDevice[]> =>
  CryptoDevice.find({ session: { $in: sessionIds } })
    .lean<ICryptoDevice[]>()
    .exec();

/** Everything about an account's encrypted chats: starting over, or deleting the account. */
export const deleteAllCrypto = async (
  userId: string,
  { identity = true }: { identity?: boolean } = {},
): Promise<void> => {
  await Promise.all([
    CryptoDevice.deleteMany({ user: userId }).exec(),
    CryptoOneTimeKey.deleteMany({ user: userId }).exec(),
    CryptoEvent.deleteMany({ user: userId }).exec(),
    CryptoTrust.deleteMany({ signer: userId }).exec(),
    CryptoBackupKey.deleteMany({ user: userId }).exec(),
  ]);
  if (identity) await CryptoIdentity.deleteOne({ user: userId }).exec();
};

export const markCryptoChanged = async (userId: string): Promise<void> => {
  await CryptoIdentity.updateOne({ user: userId }, { $set: { changedAt: new Date() } }).exec();
};

/** Who among these changed their devices or identity after `since`. */
export const changedSince = async (userIds: string[], since: Date): Promise<string[]> => {
  const rows = await CryptoIdentity.find({ user: { $in: userIds }, changedAt: { $gt: since } })
    .select("user")
    .lean<{ user: Types.ObjectId }[]>()
    .exec();
  return rows.map((r) => r.user.toString());
};
