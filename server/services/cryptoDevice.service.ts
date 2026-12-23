import { CryptoDevice, type ICryptoDevice } from "../models/crypto.model.ts";
import { Session } from "../models/session.model.ts";
import { findKeyListenerIds, findPlainGroupsOf } from "../repositories/chat.repository.ts";
import {
  deleteDevices,
  findDevicesOfSessions,
  markCryptoChanged,
} from "../repositories/crypto.repository.ts";
import { setUserE2eeGroups } from "../repositories/user.repository.ts";
import { toUsers } from "../sockets/realtime.ts";
import { sendChatUpdate } from "./chatView.service.ts";

/*
 * Which devices can read someone's encrypted chats. A device belongs to a sign-in:
 * signing out, or ending the session from another device, takes it off the account, so
 * no new message is encrypted to it. A sign-in that merely ran out keeps its device,
 * because signing in again on the same browser picks it up.
 */

/** A device whose sign-in ran out is dropped after this long without being used */
const UNUSED_DEVICE_MS = 90 * 24 * 60 * 60 * 1000;

/** Tells this person's devices, and everyone in an encrypted chat with them, to look at their keys again. */
export const announceKeyChange = async (userId: string): Promise<void> => {
  await markCryptoChanged(userId);
  toUsers([userId, ...(await findKeyListenerIds(userId))]).emit("crypto:sync");
};

// ─── Ready for encrypted groups (M16) ─────────────────────────────────────────
// A group can only switch over once every app its members use can read it there. Apps say
// that they can when they open; one from before Milestone 16 doesn't.

/** How long a device with an old app holds things up after it was last used */
const OLD_APP_MS = 14 * 24 * 60 * 60 * 1000;

/** Works out again whether someone is ready, and tells their groups' admins if that changed. */
export const refreshGroupReadiness = async (userId: string): Promise<void> => {
  const old = await CryptoDevice.exists({ user: userId, spare: false, groups: { $ne: true } });
  if (!(await setUserE2eeGroups(userId, !old))) return;
  for (const chat of await findPlainGroupsOf(userId)) {
    await sendChatUpdate(chat, chat.admins.map(String));
  }
};

/** Stops waiting for devices whose old app hasn't been used for two weeks (the sweeper). */
export const forgiveOldApps = async (now = new Date(), limit = 100): Promise<number> => {
  const idle = await CryptoDevice.find({
    spare: false,
    groups: { $ne: true },
    lastSeenAt: { $lt: new Date(now.getTime() - OLD_APP_MS) },
  })
    .limit(limit)
    .lean<ICryptoDevice[]>()
    .exec();
  if (idle.length === 0) return 0;
  // If it's ever opened again, it says itself what it can do
  await CryptoDevice.updateMany(
    { _id: { $in: idle.map((d) => d._id) } },
    { $set: { groups: true } },
  ).exec();
  for (const userId of new Set(idle.map((d) => d.user.toString()))) {
    await refreshGroupReadiness(userId);
  }
  return idle.length;
};

const remove = async (devices: ICryptoDevice[]): Promise<void> => {
  await deleteDevices(devices);
  for (const userId of new Set(devices.map((d) => d.user.toString()))) {
    await announceKeyChange(userId);
    await refreshGroupReadiness(userId);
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
