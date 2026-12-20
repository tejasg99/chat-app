import crypto from "crypto";

/*
 * Time-based one-time passwords (RFC 6238, the codes authenticator apps show):
 * HMAC-SHA1 over the 30-second step number, 6 digits. Secrets are 20 random
 * bytes, shown to people as base32 (RFC 4648).
 */

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Codes from one step before or after are accepted too, for clock drift */
export const TOTP_WINDOW = 1;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const base32Encode = (bytes: Buffer): string => {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
};

export const base32Decode = (text: string): Buffer => {
  const clean = text.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error("Invalid base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
};

/** A new secret, base32 */
export const generateTotpSecret = (): string => base32Encode(crypto.randomBytes(20));

export const currentStep = (now: number = Date.now()): number =>
  Math.floor(now / 1000 / TOTP_STEP_SECONDS);

/** The code for one time step (HOTP, RFC 4226) */
export const totpCode = (secret: string, step: number): string => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
};

/**
 * The time step a code belongs to, if it's valid now (within TOTP_WINDOW steps).
 * Callers must refuse a step at or before the last one used, so a code works once.
 */
export const matchTotpStep = (
  secret: string,
  code: string,
  now: number = Date.now(),
): number | null => {
  if (!/^\d{6}$/.test(code)) return null;
  const step = currentStep(now);
  for (let offset = -TOTP_WINDOW; offset <= TOTP_WINDOW; offset++) {
    const expected = Buffer.from(totpCode(secret, step + offset));
    if (crypto.timingSafeEqual(expected, Buffer.from(code))) return step + offset;
  }
  return null;
};

/** The otpauth:// URI authenticator apps read from a QR code */
export const otpauthUri = (secret: string, account: string, issuer: string): string =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?${new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  })}`;
