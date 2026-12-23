import { Types } from "mongoose";
import {
  CryptoBackupKey,
  CryptoDevice,
  CryptoEvent,
  CryptoIdentity,
  CryptoOneTimeKey,
  CryptoTrust,
  type ICryptoBackupKey,
  type ICryptoDevice,
  type ICryptoEvent,
  type ICryptoIdentity,
  type ICryptoTrust,
} from "../models/crypto.model.ts";
import {
  changedSince,
  deleteAllCrypto,
  deleteDevices,
  findDeviceOfSession,
  findIdentity,
  findSpare,
} from "../repositories/crypto.repository.ts";
import {
  findDirectChatsByUserId,
  findEncryptedGroupPeople,
  findKeyPartnerIds,
  findEncryptedChatIds,
} from "../repositories/chat.repository.ts";
import { findUserGates, findUserNames, setUserE2ee } from "../repositories/user.repository.ts";
import { toUsers } from "../sockets/realtime.ts";
import { redisClient } from "../config/redis.ts";
import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";
import { hasBlocked } from "../utils/privacy.ts";
import {
  personId,
  plainId,
  type BackupKeysBody,
  type SetupCryptoBody,
  type SignaturesBody,
  type SpareBody,
  type ToDeviceBody,
  type UploadKeysBody,
  type UploadKeysInput,
} from "../validations/crypto.validation.ts";
import { sendChatUpdate } from "./chatView.service.ts";
import { announceKeyChange, refreshGroupReadiness } from "./cryptoDevice.service.ts";
import { postSystemMessage } from "./message.service.ts";
import { isRecentlyAuthenticated, isSessionActive } from "./session.service.ts";

/*
 * The server's part in encrypted chats (M15, groups M16): a directory of public keys and a post box
 * for message keys. It never holds anything that opens a message. Clients check every
 * signature themselves, because a server that wanted to cheat would lie here.
 */

const MAX_DEVICES = 20;
const MAX_BACKUP_KEYS = 50_000;
const SYNC_PAGE = 100;
const BACKUP_PAGE = 200;
/** Clocks of two API nodes may differ a little; hearing of a change twice is harmless */
const CLOCK_SLACK_MS = 5_000;

type Signatures = Record<string, Record<string, string>>;
interface Signed {
  keys: Record<string, string>;
  signatures?: Signatures;
}

const parse = (json: string): Signed => JSON.parse(json) as Signed;

/** Adds what `signer` signed to a stored key. Only their own signatures count. */
const addSignatures = (stored: string, signer: string, made: Signatures): string => {
  const key = parse(stored);
  const me = personId(signer);
  return JSON.stringify({
    ...key,
    signatures: { ...key.signatures, [me]: { ...key.signatures?.[me], ...made[me] } },
  });
};

/** The base64 key inside a signed key, which the library also uses to name it. */
const keyOf = (json: string): string => Object.values(parse(json).keys)[0] ?? "";

const requireIdentity = async (userId: string): Promise<ICryptoIdentity> => {
  const identity = await findIdentity(userId);
  if (!identity) throw new ApiError(409, "Set up encrypted chats first", ["not_set_up"]);
  return identity;
};

const requireDevice = async (userId: string, sessionId: string): Promise<ICryptoDevice> => {
  const device = await findDeviceOfSession(userId, sessionId);
  if (!device) throw new ApiError(404, "This device isn't set up", ["unknown_device"]);
  return device;
};

// ─── The account ──────────────────────────────────────────────────────────────

/**
 * What a client needs to pick up where it left off. A browser that signs in again keeps
 * its device: it moves to the new session, once the one it belonged to is over.
 */
export const openCryptoService = async (
  userId: string,
  sessionId: string,
  { deviceId, groups }: { deviceId?: string | null; groups: boolean },
) => {
  const [identity, spare] = await Promise.all([findIdentity(userId), findSpare(userId)]);
  let device: "none" | "known" | "unknown" = deviceId ? "unknown" : "none";
  if (deviceId) {
    const found = await CryptoDevice.findOne({ user: userId, deviceId, spare: false })
      .lean<ICryptoDevice>()
      .exec();
    if (found && String(found.session) === sessionId) device = "known";
    else if (found && !(await isSessionActive(String(found.session), userId))) {
      await CryptoDevice.updateOne(
        { _id: found._id, session: found.session },
        { $set: { session: sessionId, lastSeenAt: new Date() } },
      ).exec();
      device = "known";
    }
    if (found && device === "known" && (found.groups === true) !== groups) {
      await CryptoDevice.updateOne({ _id: found._id }, { $set: { groups } }).exec();
      await refreshGroupReadiness(userId);
    }
  }
  return {
    enabled: !!identity,
    masterKey: identity?.master ?? null,
    sealed: identity?.sealed ?? null,
    backup: identity && {
      version: String(identity.backupVersion),
      publicKey: identity.backupKey,
    },
    device,
    spareAt: spare?.lastSeenAt.toISOString() ?? null,
    // Starting over and a new phrase need a fresh sign-in: the app asks for it up front
    fresh: await isRecentlyAuthenticated(sessionId),
  };
};

const NOTICE_CHATS = 200;

/** "X's security number changed", in each encrypted chat. Their clients also notice it themselves. */
const announceNewIdentity = async (userId: string): Promise<void> => {
  const name = (await findUserNames([userId])).get(userId) ?? "Someone";
  for (const chatId of await findEncryptedChatIds(userId, NOTICE_CHATS)) {
    await postSystemMessage(chatId, "keys_changed", { id: userId, name });
  }
};

export const setupCryptoService = async (
  userId: string,
  sessionId: string,
  { keys, sealed, backupKey, replace }: SetupCryptoBody,
): Promise<{ backupVersion: string }> => {
  const me = personId(userId);
  if (Object.values(keys).some((k) => k.user_id !== me)) {
    throw new ApiError(400, "Those keys aren't yours");
  }
  const existing = await findIdentity(userId);
  if (existing && !replace) {
    throw new ApiError(409, "Encrypted chats are already set up on this account", [
      "already_set_up",
    ]);
  }
  if (existing && !(await isRecentlyAuthenticated(sessionId))) {
    throw new ApiError(403, "Confirm it's you first", ["reauth_required"]);
  }

  const backupVersion = (existing?.backupVersion ?? 0) + 1;
  const fields = {
    master: JSON.stringify(keys.master),
    selfSigning: JSON.stringify(keys.selfSigning),
    userSigning: JSON.stringify(keys.userSigning),
    sealed,
    backupKey,
    backupVersion,
    changedAt: new Date(),
  };
  if (existing) {
    // Other devices hold the old identity and couldn't be trusted with the new one
    await deleteAllCrypto(userId, { identity: false });
    await CryptoIdentity.updateOne({ user: userId }, { $set: fields }).exec();
    await announceKeyChange(userId);
    await announceNewIdentity(userId);
  } else {
    try {
      await CryptoIdentity.create({ user: userId, ...fields });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      throw new ApiError(409, "Encrypted chats are already set up on this account", [
        "already_set_up",
      ]);
    }
  }
  return { backupVersion: String(backupVersion) };
};

/** A new recovery phrase. Message keys are backed up again under it, so the old ones go. */
export const changeRecoveryService = async (
  userId: string,
  sessionId: string,
  { sealed, backupKey }: { sealed: string; backupKey: string },
): Promise<{ backupVersion: string }> => {
  await requireDevice(userId, sessionId);
  if (!(await isRecentlyAuthenticated(sessionId))) {
    throw new ApiError(403, "Confirm it's you first", ["reauth_required"]);
  }
  const updated = await CryptoIdentity.findOneAndUpdate(
    { user: userId },
    { $set: { sealed, backupKey }, $inc: { backupVersion: 1 } },
    { returnDocument: "after" },
  )
    .lean<ICryptoIdentity>()
    .exec();
  if (!updated) throw new ApiError(409, "Set up encrypted chats first", ["not_set_up"]);
  await CryptoBackupKey.deleteMany({
    user: userId,
    version: { $lt: updated.backupVersion },
  }).exec();
  toUsers([userId]).emit("crypto:sync");
  return { backupVersion: String(updated.backupVersion) };
};

// ─── Keys ─────────────────────────────────────────────────────────────────────

const storeOneTimeKeys = async (
  userId: string,
  deviceId: string,
  keys: UploadKeysBody["one_time_keys"] = {},
): Promise<void> => {
  const rows = Object.entries(keys);
  if (rows.length === 0) return;
  await CryptoOneTimeKey.bulkWrite(
    rows.map(([keyId, key]) => ({
      updateOne: {
        filter: { user: new Types.ObjectId(userId), deviceId, keyId },
        // A key that's there already stays: it may have been handed out as it is
        update: { $setOnInsert: { key: JSON.stringify(key) } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
};

const countOneTimeKeys = (userId: string, deviceId: string): Promise<number> =>
  CryptoOneTimeKey.countDocuments({ user: userId, deviceId }).exec();

const fallbackOf = (keys: UploadKeysBody["fallback_keys"]): ICryptoDevice["fallback"] => {
  const [first] = Object.entries(keys ?? {});
  return first && { id: first[0], key: JSON.stringify(first[1]), used: false };
};

export const uploadKeysService = async (
  userId: string,
  sessionId: string,
  { deviceId, groups, keys: body }: UploadKeysInput,
): Promise<{ oneTimeKeys: number }> => {
  await requireIdentity(userId);
  let device = await findDeviceOfSession(userId, sessionId);

  if (body.device_keys && device?.deviceId !== deviceId) {
    const { user_id, device_id } = body.device_keys;
    if (user_id !== personId(userId) || device_id !== deviceId) {
      throw new ApiError(400, "Those keys aren't this device's");
    }
    if ((await CryptoDevice.countDocuments({ user: userId, spare: false }).exec()) >= MAX_DEVICES) {
      throw new ApiError(400, "Too many devices. Sign out of one you don't use");
    }
    // One device per sign-in: this browser started over
    if (device) await deleteDevices([device]);
    try {
      device = (
        await CryptoDevice.create({
          user: userId,
          deviceId,
          session: sessionId,
          keys: JSON.stringify(body.device_keys),
          groups,
          lastSeenAt: new Date(),
        })
      ).toObject();
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      throw new ApiError(409, "That device id is taken", ["unknown_device"]);
    }
    await announceKeyChange(userId);
    await refreshGroupReadiness(userId);
  }
  if (!device || device.deviceId !== deviceId) {
    throw new ApiError(404, "This device isn't set up", ["unknown_device"]);
  }

  const fallback = fallbackOf(body.fallback_keys);
  if (fallback) await CryptoDevice.updateOne({ _id: device._id }, { $set: { fallback } }).exec();
  await storeOneTimeKeys(userId, deviceId, body.one_time_keys);
  return { oneTimeKeys: await countOneTimeKeys(userId, deviceId) };
};

const addingKey = (adminId: string): string => `crypto:adding:${adminId}`;
const ADDING_SECONDS = 10 * 60;

/**
 * An admin is about to add these people to an encrypted group (M16). The member list with
 * their keys has to be signed first, so their keys can be looked up a little early.
 */
export const allowKeysForAdding = async (adminId: string, ids: string[]): Promise<void> => {
  await redisClient
    .multi()
    .sadd(addingKey(adminId), ids)
    .expire(addingKey(adminId), ADDING_SECONDS)
    .exec();
};

/**
 * People whose keys someone may look up: themselves, those they share a chat with, and
 * those they're adding to an encrypted group right now.
 */
const reachablePeople = async (userId: string, asked: string[]): Promise<string[]> => {
  const allowed = new Set([userId, ...(await findKeyPartnerIds(userId))]);
  const wanted = [...new Set(asked)];
  if (wanted.some((id) => !allowed.has(id))) {
    for (const id of await redisClient.smembers(addingKey(userId))) allowed.add(id);
  }
  return wanted.filter((id) => allowed.has(id));
};

export const queryKeysService = async (userId: string, asked: string[]) => {
  const people = await reachablePeople(userId, asked);
  const [identities, devices, trust] = await Promise.all([
    CryptoIdentity.find({ user: { $in: people } })
      .lean<ICryptoIdentity[]>()
      .exec(),
    CryptoDevice.find({ user: { $in: people } })
      .select("user deviceId keys")
      .lean<ICryptoDevice[]>()
      .exec(),
    CryptoTrust.find({ signer: userId, target: { $in: people } })
      .lean<ICryptoTrust[]>()
      .exec(),
  ]);

  const answer = {
    device_keys: {} as Record<string, Record<string, unknown>>,
    master_keys: {} as Record<string, unknown>,
    self_signing_keys: {} as Record<string, unknown>,
    user_signing_keys: {} as Record<string, unknown>,
    failures: {},
  };
  // Someone who isn't there (or isn't yours to ask about) simply has no devices
  for (const id of asked) answer.device_keys[personId(id)] = {};
  for (const d of devices) {
    answer.device_keys[personId(d.user.toString())][d.deviceId] = parse(d.keys);
  }
  for (const identity of identities) {
    const id = identity.user.toString();
    const verified = trust.find((t) => t.target.toString() === id);
    answer.master_keys[personId(id)] = parse(
      verified
        ? addSignatures(identity.master, userId, JSON.parse(verified.signatures) as Signatures)
        : identity.master,
    );
    answer.self_signing_keys[personId(id)] = parse(identity.selfSigning);
    if (id === userId) answer.user_signing_keys[personId(id)] = parse(identity.userSigning);
  }
  return answer;
};

/** Hands out one unused key per device, each to one person only. */
export const claimKeysService = async (
  userId: string,
  wanted: Record<string, Record<string, string>>,
) => {
  const allowed = new Set(await reachablePeople(userId, Object.keys(wanted).map(plainId)));
  const answer: Record<string, Record<string, Record<string, unknown>>> = {};
  const claimFrom = async ([person, devices]: [string, Record<string, string>]) => {
    const id = plainId(person);
    if (!allowed.has(id)) return;
    answer[person] = {};
    for (const deviceId of Object.keys(devices).slice(0, MAX_DEVICES + 1)) {
      const claimed = await CryptoOneTimeKey.findOneAndDelete({ user: id, deviceId }).lean().exec();
      if (claimed) {
        answer[person][deviceId] = { [claimed.keyId]: JSON.parse(claimed.key) };
        continue;
      }
      const device = await CryptoDevice.findOneAndUpdate(
        { user: id, deviceId, fallback: { $exists: true } },
        { $set: { "fallback.used": true } },
      )
        .lean<ICryptoDevice>()
        .exec();
      if (device?.fallback) {
        answer[person][deviceId] = { [device.fallback.id]: JSON.parse(device.fallback.key) };
      }
    }
  };
  // The first message to a big group asks for everyone's at once
  await Promise.all(Object.entries(wanted).map(claimFrom));
  return { one_time_keys: answer, failures: {} };
};

/** Signatures this person made: on their own devices and identity, or on someone they verified. */
export const uploadSignaturesService = async (
  userId: string,
  body: SignaturesBody,
): Promise<void> => {
  const identity = await requireIdentity(userId);
  const allowed = new Set(await reachablePeople(userId, Object.keys(body).map(plainId)));
  let signedDevice = false;

  for (const [person, targets] of Object.entries(body)) {
    const id = plainId(person);
    if (!allowed.has(id)) continue;
    for (const [name, { signatures }] of Object.entries(targets).slice(0, MAX_DEVICES)) {
      if (id !== userId) {
        const theirs = await findIdentity(id);
        // Only on the identity they have now
        if (!theirs || keyOf(theirs.master) !== name) continue;
        await CryptoTrust.updateOne(
          { signer: userId, target: id },
          { $set: { signatures: JSON.stringify(signatures) } },
          { upsert: true },
        ).exec();
        continue;
      }
      if (keyOf(identity.master) === name) {
        const master = addSignatures(identity.master, userId, signatures);
        await CryptoIdentity.updateOne({ user: userId }, { $set: { master } }).exec();
        continue;
      }
      const device = await CryptoDevice.findOne({ user: userId, deviceId: name })
        .lean<ICryptoDevice>()
        .exec();
      if (!device) continue;
      const keys = addSignatures(device.keys, userId, signatures);
      await CryptoDevice.updateOne({ _id: device._id }, { $set: { keys } }).exec();
      signedDevice = true;
    }
  }
  await announceKeyChange(userId);

  // From the first signed device on, others can write to them encrypted
  if (signedDevice && (await setUserE2ee(userId))) {
    for (const chat of await findDirectChatsByUserId(userId)) await sendChatUpdate(chat);
    await refreshGroupReadiness(userId);
    toUsers([userId]).emit("crypto:sync");
  }
};

// ─── Between devices ──────────────────────────────────────────────────────────

export const sendToDeviceService = async (
  userId: string,
  sessionId: string,
  { type, messages }: ToDeviceBody,
): Promise<void> => {
  await requireDevice(userId, sessionId);
  const people = await reachablePeople(userId, Object.keys(messages).map(plainId));
  // Nothing from someone they blocked, except in a group they're both in: messages there
  // still reach them, so the keys have to as well
  const gates = await findUserGates(people);
  const together = gates.some((u) => hasBlocked(u, userId))
    ? await findEncryptedGroupPeople(userId)
    : new Set<string>();
  const open = gates
    .filter((u) => !hasBlocked(u, userId) || together.has(u._id.toString()))
    .map((u) => u._id.toString());

  const existing = await CryptoDevice.find({ user: { $in: open } })
    .select("user deviceId")
    .lean<Pick<ICryptoDevice, "user" | "deviceId">[]>()
    .exec();
  const rows = existing.flatMap(({ user, deviceId }) => {
    const forPerson = messages[personId(user.toString())];
    const content = Object.hasOwn(forPerson, deviceId) ? forPerson[deviceId] : undefined;
    return content
      ? [{ user, deviceId, sender: userId, type, content: JSON.stringify(content) }]
      : [];
  });
  if (rows.length === 0) return;
  await CryptoEvent.insertMany(rows);
  toUsers([...new Set(rows.map((r) => r.user.toString()))]).emit("crypto:sync");
};

const toEvent = (e: ICryptoEvent) => ({
  id: e._id.toString(),
  event: {
    type: e.type,
    sender: personId(e.sender.toString()),
    content: JSON.parse(e.content) as unknown,
  },
});

/**
 * What's waiting for this device. Events stay until the device says it has stored them
 * (`ack`, by id: two API nodes don't make ids in order, so "everything up to" could lose one).
 */
export const syncCryptoService = async (
  userId: string,
  sessionId: string,
  { token, ack }: { token?: string | null; ack: string[] },
) => {
  const device = await requireDevice(userId, sessionId);
  const { deviceId } = device;
  const now = Date.now();
  if (ack.length > 0) {
    await CryptoEvent.deleteMany({ user: userId, deviceId, _id: { $in: ack } }).exec();
  }
  // Once an hour is enough to tell which devices are in use
  if (now - device.lastSeenAt.getTime() > 60 * 60 * 1000) {
    await CryptoDevice.updateOne({ _id: device._id }, { $set: { lastSeenAt: new Date() } }).exec();
  }

  const [events, oneTimeKeys, changed] = await Promise.all([
    CryptoEvent.find({ user: userId, deviceId })
      .sort({ _id: 1 })
      .limit(SYNC_PAGE + 1)
      .lean<ICryptoEvent[]>()
      .exec(),
    countOneTimeKeys(userId, deviceId),
    token
      ? findKeyPartnerIds(userId).then((partners) =>
          changedSince([userId, ...partners], new Date(Number(token) - CLOCK_SLACK_MS)),
        )
      : [],
  ]);
  return {
    events: events.slice(0, SYNC_PAGE).map(toEvent),
    more: events.length > SYNC_PAGE,
    token: String(now),
    changed,
    oneTimeKeys,
    unusedFallback: !!device.fallback && !device.fallback.used,
  };
};

/** Signing out: this device gets no more message keys. */
export const removeDeviceService = async (userId: string, sessionId: string): Promise<void> => {
  const device = await findDeviceOfSession(userId, sessionId);
  if (!device) return;
  await deleteDevices([device]);
  await announceKeyChange(userId);
  await refreshGroupReadiness(userId);
};

// ─── Backup ───────────────────────────────────────────────────────────────────

const requireBackup = async (userId: string, version: string): Promise<number> => {
  const identity = await requireIdentity(userId);
  if (String(identity.backupVersion) !== version) {
    throw new ApiError(409, "The recovery phrase was changed on another device", ["old_backup"]);
  }
  return identity.backupVersion;
};

export const putBackupService = async (
  userId: string,
  sessionId: string,
  { version: asked, rooms }: BackupKeysBody,
): Promise<void> => {
  await requireDevice(userId, sessionId);
  const version = await requireBackup(userId, asked);
  const rows = Object.entries(rooms).flatMap(([room, { sessions }]) =>
    Object.entries(sessions).map(([sessionId, entry]) => ({
      user: new Types.ObjectId(userId),
      version,
      chat: new Types.ObjectId(plainId(room)),
      sessionId,
      firstIndex: entry.first_message_index,
      data: JSON.stringify(entry.session_data),
    })),
  );
  if (rows.length === 0) return;
  if (rows.length > 500) throw new ApiError(413, "Too many keys at once");
  const held = await CryptoBackupKey.countDocuments({ user: userId, version }).exec();
  if (held + rows.length > MAX_BACKUP_KEYS) {
    logger.warn({ userId, held }, "A message key backup is full");
    throw new ApiError(413, "The backup is full");
  }

  const filterOf = ({ user, chat, sessionId }: (typeof rows)[number]) => ({
    user,
    version,
    chat,
    sessionId,
  });
  await CryptoBackupKey.bulkWrite(
    rows.flatMap((row) => [
      { updateOne: { filter: filterOf(row), update: { $setOnInsert: row }, upsert: true } },
      // A copy that starts earlier opens more messages, so it replaces a later one
      {
        updateOne: {
          filter: { ...filterOf(row), firstIndex: { $gt: row.firstIndex } },
          update: { $set: { firstIndex: row.firstIndex, data: row.data } },
        },
      },
    ]),
  );
};

export const getBackupService = async (userId: string, asked: string, cursor?: string) => {
  const version = await requireBackup(userId, asked);
  const rows = await CryptoBackupKey.find({
    user: userId,
    version,
    ...(cursor && { _id: { $gt: new Types.ObjectId(cursor) } }),
  })
    .sort({ _id: 1 })
    .limit(BACKUP_PAGE)
    .lean<ICryptoBackupKey[]>()
    .exec();
  return {
    keys: rows.map((r) => ({
      room: `!${r.chat.toString()}:c2v`,
      session: r.sessionId,
      data: {
        first_message_index: r.firstIndex,
        session_data: JSON.parse(r.data) as unknown,
      },
    })),
    next: rows.length === BACKUP_PAGE ? rows[rows.length - 1]._id.toString() : null,
  };
};

// ─── The spare device ─────────────────────────────────────────────────────────

export const putSpareService = async (
  userId: string,
  sessionId: string,
  body: SpareBody,
): Promise<void> => {
  await requireDevice(userId, sessionId);
  const { device_keys: keys, device_id: deviceId } = body;
  if (keys.user_id !== personId(userId) || keys.device_id !== deviceId) {
    throw new ApiError(400, "Those keys aren't yours");
  }
  const spareData = JSON.stringify(body.device_data);
  if (spareData.length > 100_000) throw new ApiError(413, "That device is too large");
  const old = await findSpare(userId);
  if (old) await deleteDevices([old]);
  await CryptoDevice.create({
    user: userId,
    deviceId,
    keys: JSON.stringify(keys),
    spare: true,
    spareData,
    lastSeenAt: new Date(),
    ...(body.fallback_keys && { fallback: fallbackOf(body.fallback_keys) }),
  });
  await storeOneTimeKeys(userId, deviceId, body.one_time_keys);
  await announceKeyChange(userId);
};

export const getSpareService = async (userId: string) => {
  const spare = await findSpare(userId);
  return spare?.spareData ? { deviceId: spare.deviceId, data: spare.spareData } : null;
};

export const spareEventsService = async (userId: string, deviceId: string, cursor?: string) => {
  const events = await CryptoEvent.find({
    user: userId,
    deviceId,
    ...(cursor && { _id: { $gt: new Types.ObjectId(cursor) } }),
  })
    .sort({ _id: 1 })
    .limit(SYNC_PAGE)
    .lean<ICryptoEvent[]>()
    .exec();
  return {
    events: events.map(toEvent),
    next: events.length === SYNC_PAGE ? events[events.length - 1]._id.toString() : null,
  };
};
