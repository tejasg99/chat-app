import crypto from "crypto";
import { env } from "../config/env.ts";

/*
 * Encrypts small secrets at rest (two-step sign-in seeds) with AES-256-GCM, so a
 * copy of the database alone can't produce anyone's codes. The key comes from
 * TWO_FACTOR_ENCRYPTION_KEY (required in production); elsewhere it's derived
 * from JWT_ACCESS_SECRET so development needs no extra setting.
 *
 * Stored as "v1.<iv>.<tag>.<ciphertext>", base64url.
 */

const key = (): Buffer =>
  env.twoFactorEncryptionKey
    ? crypto.createHash("sha256").update(env.twoFactorEncryptionKey).digest()
    : Buffer.from(
        crypto.hkdfSync("sha256", env.jwtAccessSecret, "chat2vent", "two-factor-secrets", 32),
      );

export const sealSecret = (plain: string): string => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), data]
    .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
    .join(".");
};

/** Throws when the value was sealed with another key or has been tampered with */
export const openSecret = (sealed: string): string => {
  const [version, iv, tag, data] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("Unknown sealed secret format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(data, "base64url")),
    decipher.final(),
  ]).toString("utf8");
};
