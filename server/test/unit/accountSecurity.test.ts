import crypto from "crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "../../config/env.ts";
import { breachCount } from "../../services/pwnedPassword.service.ts";
import { base32Decode, base32Encode, matchTotpStep, totpCode } from "../../utils/totp.ts";
import { openSecret, sealSecret } from "../../utils/secretBox.ts";

const mutableEnv = env as { pwnedPasswordsCheck: boolean };

afterEach(() => {
  vi.unstubAllGlobals();
  mutableEnv.pwnedPasswordsCheck = false;
});

describe("breached-password check (S26)", () => {
  const sha1 = (p: string) => crypto.createHash("sha1").update(p).digest("hex").toUpperCase();

  it("sends only the first 5 characters of the hash and matches the rest locally", async () => {
    mutableEnv.pwnedPasswordsCheck = true;
    const hash = sha1("password123");
    const fetchMock = vi.fn(
      async () =>
        new Response(`0000000000000000000000000000000000A:0\r\n${hash.slice(5)}:251682\r\n`),
    );
    vi.stubGlobal("fetch", fetchMock);

    expect(await breachCount("password123")).toBe(251682);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect(url).not.toContain(hash.slice(5));
    expect((init.headers as Record<string, string>)["Add-Padding"]).toBe("true");
  });

  it("allows a password it can't check", async () => {
    mutableEnv.pwnedPasswordsCheck = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    expect(await breachCount("password123")).toBe(0);
  });

  it("doesn't call out when switched off", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await breachCount("password123")).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("TOTP (RFC 6238)", () => {
  // RFC 6238 appendix B, SHA-1, secret "12345678901234567890"
  const secret = base32Encode(Buffer.from("12345678901234567890"));

  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("matches the RFC vector at T=%i", (seconds, expected) => {
    expect(totpCode(secret, Math.floor(seconds / 30))).toBe(expected);
  });

  it("round-trips base32", () => {
    const bytes = crypto.randomBytes(20);
    expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
  });

  it("accepts one step of drift either way, no more", () => {
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(matchTotpStep(secret, totpCode(secret, step - 1), now)).toBe(step - 1);
    expect(matchTotpStep(secret, totpCode(secret, step + 1), now)).toBe(step + 1);
    expect(matchTotpStep(secret, totpCode(secret, step + 2), now)).toBeNull();
    expect(matchTotpStep(secret, "12345", now)).toBeNull();
  });
});

describe("sealed secrets", () => {
  it("round-trips and refuses tampering", () => {
    const sealed = sealSecret("JBSWY3DPEHPK3PXP");
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(openSecret(sealed)).toBe("JBSWY3DPEHPK3PXP");
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => openSecret(parts.join("."))).toThrow();
  });
});
