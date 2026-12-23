import { z } from "zod";

/*
 * What encrypted-chat clients send. The server can't check the cryptography (clients do),
 * so this checks shape and size, and that every id is one we could have made.
 */

/** People and chats inside the encryption library: "@<id>:c2v" and "!<id>:c2v" */
const PERSON = /^@[a-f0-9]{24}:c2v$/;
const ROOM = /^![a-f0-9]{24}:c2v$/;
export const personId = (userId: string): string => `@${userId}:c2v`;
export const plainId = (id: string): string => id.slice(1, -4);

/** Base64 as keys and ids are written, with an algorithm in front for key ids */
const base64 = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[A-Za-z0-9+/_-]+=*$/, "Invalid key");
const deviceId = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9+/-]+=*$/, "Invalid device id");
const keyId = z.string().regex(/^[a-z0-9_]{1,32}:[A-Za-z0-9+/_=-]{1,128}$/, "Invalid key id");
const person = z.string().regex(PERSON, "Invalid person");

const signatures = z.record(person, z.record(keyId, base64(200)));
const publicKey = z.object({
  user_id: person,
  usage: z.array(z.enum(["master", "self_signing", "user_signing"])).length(1),
  keys: z.record(keyId, base64(100)),
  signatures: signatures.optional(),
});

/** A public key sent as JSON text, checked and written out again with known fields only */
const publicKeyJson = z
  .string()
  .max(4000)
  .transform((text, ctx) => {
    try {
      return publicKey.parse(JSON.parse(text));
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid public key" });
      return z.NEVER;
    }
  });

export const openCryptoSchema = z.object({
  deviceId: deviceId.nullish(),
  /** This app can handle encrypted groups (M16). Older ones don't say. */
  groups: z.boolean().default(false),
});

const sealed = z
  .string()
  .max(2000)
  .regex(/^v1\.[A-Za-z0-9+/]+=*\.[A-Za-z0-9+/]+=*$/, "Invalid sealed keys");

export const setupCryptoSchema = z.object({
  keys: z.object({ master: publicKeyJson, selfSigning: publicKeyJson, userSigning: publicKeyJson }),
  sealed,
  backupKey: base64(100),
  replace: z.boolean().default(false),
});

export const changeRecoverySchema = z.object({ sealed, backupKey: base64(100) });

const deviceKeys = z.object({
  user_id: person,
  device_id: deviceId,
  algorithms: z.array(z.string().max(100)).max(10),
  keys: z.record(keyId, base64(100)),
  signatures,
  dehydrated: z.boolean().optional(),
});
const signedKeys = z.record(
  keyId,
  z.object({ key: base64(100), fallback: z.boolean().optional(), signatures }),
);
/** The library never keeps more than 50 one-time keys on the server */
const oneTimeKeys = signedKeys.refine((k) => Object.keys(k).length <= 100, "Too many keys");

/** People one request can be about: a whole group */
const MAX_PEOPLE = 50;

export const uploadKeysSchema = z.object({
  deviceId,
  groups: z.boolean().default(false),
  keys: z.object({
    device_keys: deviceKeys.optional(),
    one_time_keys: oneTimeKeys.optional(),
    fallback_keys: signedKeys.refine((k) => Object.keys(k).length <= 1, "Too many keys").optional(),
  }),
});

export const queryKeysSchema = z.object({
  users: z.array(z.string().regex(/^[a-f0-9]{24}$/, "Invalid id")).max(250),
});

export const claimKeysSchema = z.object({
  one_time_keys: z
    .record(person, z.record(deviceId, z.literal("signed_curve25519")))
    .refine((k) => Object.keys(k).length <= MAX_PEOPLE, "Too many people"),
});

/** Signed copies of keys: your devices', your own identity's, or someone you verified */
export const signaturesSchema = z.record(
  person,
  z.record(z.string().max(128), z.object({ signatures })),
);

export const toDeviceSchema = z.object({
  // Message keys, or a note that there are none. Nothing else is passed between devices
  type: z.enum(["m.room.encrypted", "m.room_key.withheld"]),
  messages: z
    .record(person, z.record(deviceId, z.record(z.string().max(100), z.unknown())))
    .refine((m) => Object.keys(m).length <= MAX_PEOPLE, "Too many people"),
});

export const syncCryptoSchema = z.object({
  token: z
    .string()
    .regex(/^\d{1,16}$/, "Invalid token")
    .nullish(),
  ack: z
    .array(z.string().regex(/^[a-f0-9]{24}$/, "Invalid id"))
    .max(200)
    .default([]),
});

export const backupKeysSchema = z.object({
  version: z.string().regex(/^\d{1,9}$/, "Invalid version"),
  rooms: z.record(
    z.string().regex(ROOM, "Invalid chat"),
    z.object({
      sessions: z.record(
        base64(100),
        z.object({
          first_message_index: z.number().int().min(0),
          session_data: z.object({
            ephemeral: base64(100),
            mac: base64(100),
            ciphertext: base64(8000),
          }),
        }),
      ),
    }),
  ),
});

const cursor = z
  .string()
  .regex(/^[a-f0-9]{24}$/, "Invalid cursor")
  .optional();
export const readBackupSchema = z.object({
  version: z.string().regex(/^\d{1,9}$/, "Invalid version"),
  cursor,
});
export const spareEventsSchema = z.object({ deviceId, cursor });

export const spareSchema = z.object({
  device_id: deviceId,
  device_data: z.record(z.string().max(100), z.unknown()),
  device_keys: deviceKeys,
  one_time_keys: oneTimeKeys.optional(),
  fallback_keys: signedKeys.optional(),
});

export type SetupCryptoBody = z.infer<typeof setupCryptoSchema>;
export type UploadKeysInput = z.infer<typeof uploadKeysSchema>;
export type UploadKeysBody = UploadKeysInput["keys"];
export type SignaturesBody = z.infer<typeof signaturesSchema>;
export type ToDeviceBody = z.infer<typeof toDeviceSchema>;
export type BackupKeysBody = z.infer<typeof backupKeysSchema>;
export type SpareBody = z.infer<typeof spareSchema>;
