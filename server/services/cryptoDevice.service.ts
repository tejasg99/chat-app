import { CryptoDevice, type ICryptoDevice } from "../models/crypto.model.ts";
import { Session } from "../models/session.model.ts";
import { findKeyPartnerIds } from "../repositories/chat.repository.ts";
import {
  deleteDevices,
  findDevicesOfSessions,
  markCryptoChanged,
} from "../repositories/crypto.repository.ts";
import { toUsers } from "../sockets/realtime.ts";

/*
 * Which devices can read someone's encrypted chats. A device belongs to a sign-in:
 * signing out, or ending the session from another device, takes it off the account, so
 * no new message is encrypted to it. A sign-in that merely ran out keeps its device,
 * because signing in again on the same browser picks it up.
 */

/** A device whose sign-in ran out is dropped after this long without being used */
const UNUSED_DEVICE_MS = 90 * 24 * 60 * 60 * 1000;

/** Tells this person's devices, and everyone they talk to directly, to look at their keys again. */
export const announceKeyChange = async (userId: string): Promise<void> => {
  await markCryptoChanged(userId);
  toUsers([userId, ...(await findKeyPartnerIds(userId))]).emit("crypto:sync");
};

const remove = async (devices: ICryptoDevice[]): Promise<void> => {
  await deleteDevices(devices);
  for (const userId of new Set(devices.map((d) => d.user.toString()))) {
    await announceKeyChange(userId);
  }
};

/** Call when sessions are ended on purpose. */
export const removeDevicesOfSessions = async (sessionIds: string[]): Promise<void> => {
  if (sessionIds.length > 0) await remove(await findDevicesOfSessions(sessionIds));
};

/** Drops devices nobody has used for 90 days and whose sign-in is over (the sweeper). */
export const pruneDevices = async (now = new Date(), limit = 100): Promise<number> => {
  const idle = await CryptoDevice.find({
    spare: false,
    lastSeenAt: { $lt: new Date(now.getTime() - UNUSED_DEVICE_MS) },
  })
    .limit(limit)
    .lean<ICryptoDevice[]>()
    .exec();
  if (idle.length === 0) return 0;
  const live = await Session.find({
    _id: { $in: idle.flatMap((d) => d.session ?? []) },
    revokedAt: null,
    expiresAt: { $gt: now },
  })
    .select("_id")
    .lean()
    .exec();
  const alive = new Set(live.map((s) => s._id.toString()));
  const dead = idle.filter((d) => !alive.has(String(d.session)));
  await remove(dead);
  return dead.length;
};
