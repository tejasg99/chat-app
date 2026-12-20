import { Session, type ISession } from "../models/session.model.ts";
import type { SessionMeta } from "../types/index.ts";

type RevokeReason = NonNullable<ISession["revokedReason"]>;

export const createSessionDoc = async (data: {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  meta: SessionMeta;
  twoFactor?: boolean;
}): Promise<ISession> => {
  const doc = await Session.create({
    user: data.userId,
    ...(data.twoFactor && { twoFactorAt: new Date() }),
    tokenHash: data.tokenHash,
    expiresAt: data.expiresAt,
    platform: data.meta.platform,
    userAgent: data.meta.userAgent.slice(0, 300),
    ip: data.meta.ip,
    lastUsedAt: new Date(),
  });
  return doc.toObject();
};

export const findSessionById = async (id: string): Promise<ISession | null> =>
  Session.findById(id).lean<ISession>().exec();

/**
 * Swaps the token hash only if it still equals `expectedHash`, so two
 * concurrent refreshes with the same token can't both rotate it.
 */
export const rotateSessionToken = async (
  id: string,
  expectedHash: string,
  update: { tokenHash: string; expiresAt: Date; meta: Pick<SessionMeta, "ip" | "userAgent"> },
): Promise<ISession | null> => {
  const now = new Date();
  return Session.findOneAndUpdate(
    { _id: id, tokenHash: expectedHash, revokedAt: null },
    {
      tokenHash: update.tokenHash,
      prevTokenHash: expectedHash,
      rotatedAt: now,
      lastUsedAt: now,
      expiresAt: update.expiresAt,
      ip: update.meta.ip,
      userAgent: update.meta.userAgent.slice(0, 300),
    },
    { returnDocument: "after" },
  )
    .lean<ISession>()
    .exec();
};

export const touchSession = async (id: string): Promise<void> => {
  await Session.updateOne({ _id: id }, { lastUsedAt: new Date() }).exec();
};

export const revokeSessionById = async (id: string, reason: RevokeReason): Promise<boolean> => {
  const res = await Session.updateOne(
    { _id: id, revokedAt: null },
    { revokedAt: new Date(), revokedReason: reason },
  ).exec();
  return res.modifiedCount > 0;
};

/** Revokes a user's active sessions (optionally keeping one) and returns their ids. */
export const revokeUserSessions = async (
  userId: string,
  reason: RevokeReason,
  exceptId?: string,
): Promise<string[]> => {
  const filter: Record<string, unknown> = { user: userId, revokedAt: null };
  if (exceptId) filter._id = { $ne: exceptId };
  const ids = (await Session.find(filter).select("_id").lean().exec()).map((s) => s._id.toString());
  if (ids.length) {
    await Session.updateMany(
      { _id: { $in: ids }, revokedAt: null },
      { revokedAt: new Date(), revokedReason: reason },
    ).exec();
  }
  return ids;
};

export const findActiveSessionsByUser = async (userId: string): Promise<ISession[]> =>
  Session.find({ user: userId, revokedAt: null, expiresAt: { $gt: new Date() } })
    .sort({ lastUsedAt: -1 })
    .lean<ISession[]>()
    .exec();

/** Records a fresh password or Google check (and optionally a two-step one) on a live session */
export const markSessionVerified = async (
  id: string,
  fields: { reauth?: boolean; twoFactor?: boolean },
): Promise<void> => {
  const now = new Date();
  await Session.updateOne(
    { _id: id, revokedAt: null },
    {
      $set: {
        ...(fields.reauth && { reauthAt: now }),
        ...(fields.twoFactor && { twoFactorAt: now }),
      },
    },
  ).exec();
};

/** Did this user ever sign in with this user agent? (any session still on record) */
export const hasSessionWithUserAgent = async (
  userId: string,
  userAgent: string,
): Promise<boolean> =>
  !!(await Session.exists({ user: userId, userAgent: userAgent.slice(0, 300) }).exec());
