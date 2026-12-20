import { User } from "../models/user.model.ts";
import { hashSecret } from "../utils/token.ts";
import { describeDevice } from "../utils/device.ts";
import { logger } from "../utils/logger.ts";
import { notifyNewSignIn } from "./accountEmail.service.ts";
import type { IUser, SessionMeta } from "../types/index.ts";

/*
 * New-device sign-in alerts (S31). Each browser gets a random device id in an
 * httpOnly cookie (utils/authCookies.ts); native apps may send their own. The
 * account keeps hashes of the last MAX_KNOWN_DEVICES it signed in from, and a
 * sign-in from any other device emails the owner.
 *
 * The first device an account ever records gets no email: that's sign-up, or an
 * account from before alerts existed signing in for the first time since.
 */

export const MAX_KNOWN_DEVICES = 20;

/** Hash stored for a device: its id when it has one, else its user agent */
export const deviceKey = (deviceId: string | undefined, userAgent: string): string =>
  hashSecret(deviceId ? `id:${deviceId}` : `ua:${userAgent}`);

/**
 * Remembers the device and emails the owner if it's new to the account. Runs in
 * the background: a slow mail provider never holds up sign-in.
 */
export const noteSignInDevice = (user: IUser, key: string, meta: SessionMeta): void => {
  const run = async () => {
    const doc = await User.findById(user._id)
      .select("+knownDevices")
      .lean<{ knownDevices?: string[] }>()
      .exec();
    const known = doc?.knownDevices ?? [];
    if (known.includes(key)) return;
    await User.updateOne(
      { _id: user._id },
      { $push: { knownDevices: { $each: [key], $slice: -MAX_KNOWN_DEVICES } } },
    ).exec();
    if (known.length === 0) return;
    notifyNewSignIn(user, {
      device: describeDevice(meta.userAgent, meta.platform),
      ip: meta.ip,
      at: new Date(),
    });
  };
  run().catch((err) =>
    logger.warn({ err, userId: user._id.toString() }, "Couldn't record sign-in device"),
  );
};
