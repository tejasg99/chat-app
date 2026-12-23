import { createHash, webcrypto } from "node:crypto";
import { GroupRoster, type IGroupRoster } from "../models/groupRoster.model.ts";
import { setGroupEpoch } from "../repositories/chat.repository.ts";
import { findIdentity } from "../repositories/crypto.repository.ts";
import { ApiError } from "../utils/ApiError.ts";
import {
  rosterBodySchema,
  type RosterBody,
  type SignedRoster,
} from "../validations/roster.validation.ts";
import type { GroupRosterDTO, IChat, StoredPhoto } from "../types/index.ts";

/*
 * Encrypted groups (M16): the signed member lists. Every change of people or admins comes
 * with a new list signed by the admin who made it. Members' devices encrypt only to people
 * in a list they could check, whatever this server says about who is in the group.
 *
 * What's checked here keeps honest clients in step with each other. It isn't what makes the
 * list trustworthy: a cheating server would skip it, which is why devices check again.
 */

export const changedMeanwhile = () =>
  new ApiError(409, "The people in this group just changed. Try again", ["roster_changed"]);

const sha256 = (text: string): string => createHash("sha256").update(text).digest("base64");

const findLatest = (chatId: string): Promise<IGroupRoster | null> =>
  GroupRoster.findOne({ chat: chatId }).sort({ epoch: -1 }).lean<IGroupRoster>().exec();

/** Refuses a change in an encrypted group that comes without a signed list. */
export const requireRoster = (chat: IChat, roster: SignedRoster | undefined): void => {
  if (chat.encryptedAt && !roster) {
    throw new ApiError(409, "This group is encrypted. Reload the app to change it", [
      "group_signature_required",
    ]);
  }
};

const parseBody = (body: string): RosterBody => {
  try {
    return rosterBodySchema.parse(JSON.parse(body));
  } catch {
    throw new ApiError(400, "Invalid member list");
  }
};

/** Whether the signer's current identity key made this signature. */
const isSignedBy = async (userId: string, { body, signature }: SignedRoster): Promise<boolean> => {
  const identity = await findIdentity(userId);
  if (!identity) return false;
  const [key] = Object.values((JSON.parse(identity.master) as { keys: object }).keys) as string[];
  try {
    const { subtle } = webcrypto;
    const raw = Buffer.from(key, "base64");
    const publicKey = await subtle.importKey("raw", raw, "Ed25519", false, ["verify"]);
    // The prefix keeps this signature from meaning anything elsewhere (client/lib/e2ee/roster.ts)
    const signed = Buffer.from(`c2v-group-1|${body}`);
    return await subtle.verify("Ed25519", publicKey, Buffer.from(signature, "base64"), signed);
  } catch {
    return false;
  }
};

export interface RosterRules {
  /** Everyone who is in the group or invited once the change is done */
  people: string[];
  /** Who may be an admin once it's done */
  admins: string[];
  /** People the list has to have, because the change is about them */
  mustHave?: string[];
  mustHaveAdmin?: string;
  /** With a new profile: another photo, or none */
  image?: StoredPhoto | null;
}

/**
 * Stores the next member list, before the change it's for is made: if that then fails, a
 * device sees someone in the list who isn't in the group, which gives nobody anything.
 * Two admins who sign at once: the second gets a 409, looks again and signs on top.
 */
export const commitRoster = async (
  chat: IChat,
  signerId: string,
  signed: SignedRoster,
  { people, admins, mustHave = [], mustHaveAdmin, image }: RosterRules,
): Promise<RosterBody> => {
  const chatId = chat._id.toString();
  const roster = parseBody(signed.body);
  if (roster.chat !== chatId || roster.by !== signerId) {
    throw new ApiError(400, "Invalid member list");
  }
  const latest = await findLatest(chatId);
  if (roster.epoch !== (latest?.epoch ?? 0) + 1) throw changedMeanwhile();
  if (roster.prev !== (latest ? sha256(latest.body) : null)) throw changedMeanwhile();

  const listed = roster.members.map((m) => m.id);
  const allowed = new Set(people);
  const allowedAdmins = new Set(admins);
  const inList = new Set(listed);
  if (inList.size !== listed.length) throw new ApiError(400, "Invalid member list");
  if (
    listed.some((id) => !allowed.has(id)) ||
    roster.admins.some((id) => !allowedAdmins.has(id) || !inList.has(id)) ||
    mustHave.some((id) => !inList.has(id)) ||
    (mustHaveAdmin && !roster.admins.includes(mustHaveAdmin))
  ) {
    // Someone joined, left or was invited since the admin's app looked
    throw changedMeanwhile();
  }

  const before = latest ? parseBody(latest.body).profile : null;
  const profileOk = signed.profile
    ? roster.profile?.hash === sha256(signed.profile) && roster.profile.by === signerId
    : roster.profile?.hash === before?.hash && roster.profile?.by === before?.by;
  if (!profileOk) throw new ApiError(400, "Invalid member list");
  if (!(await isSignedBy(signerId, signed))) {
    throw new ApiError(400, "That signature doesn't match your keys", ["bad_signature"]);
  }

  try {
    await GroupRoster.create({
      chat: chatId,
      epoch: roster.epoch,
      body: signed.body,
      signature: signed.signature,
      signer: signerId,
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw changedMeanwhile();
    throw err;
  }
  await setGroupEpoch(
    chatId,
    roster.epoch,
    signed.profile
      ? { ciphertext: signed.profile, by: signerId, ...(image !== undefined && { image }) }
      : undefined,
  );
  return roster;
};

const PAGE = 100;

/** The current list, or with `since` every list from that one on (oldest first, in pages). */
export const readRosters = async (chatId: string, since?: number): Promise<GroupRosterDTO[]> => {
  const rows = since
    ? await GroupRoster.find({ chat: chatId, epoch: { $gte: since } })
        .sort({ epoch: 1 })
        .limit(PAGE)
        .lean<IGroupRoster[]>()
        .exec()
    : [await findLatest(chatId)].filter((r) => r !== null);
  return rows.map(({ epoch, body, signature }) => ({ epoch, body, signature }));
};

/** Nobody is left in the group. */
export const deleteRosters = async (chatId: string): Promise<void> => {
  await GroupRoster.deleteMany({ chat: chatId }).exec();
};
