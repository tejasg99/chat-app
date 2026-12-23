// @vitest-environment node
import { createHmac, hkdfSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toBase64 } from "./bytes";
import { openPayload, sealPayload } from "./payload";
import { cleanPhrase, isPhrase, newPhrase, openIdentity, recoveryKeys, sealIdentity } from "./recovery";

/*
 * Known answers for what this app builds around the library, checked against another
 * implementation (Node's crypto) and published vectors. If one of these changes, phrases
 * people wrote down stop working or old reports can't be checked: add a version instead.
 */

describe("the recovery phrase", () => {
  // BIP39 reference vector: 16 zero bytes
  const zeros = `${"abandon ".repeat(11)}about`;
  const legal = "legal winner thank year wave sausage worth useful legal winner thank yellow";

  it("derives the same keys as another HKDF-SHA256", async () => {
    for (const [phrase, entropy] of [
      [zeros, Buffer.alloc(16)],
      [legal, Buffer.alloc(16, 0x7f)],
    ] as const) {
      const keys = await recoveryKeys(phrase, "user1");
      const expected = (purpose: string) =>
        Buffer.from(
          hkdfSync("sha256", entropy, "chat2vent:user1", `chat2vent recovery v1 ${purpose}`, 32),
        ).toString("hex");
      expect(Buffer.from(keys.backup).toString("hex")).toBe(expected("backup"));
      expect(Buffer.from(keys.seal).toString("hex")).toBe(expected("identity"));
      expect(Buffer.from(keys.spare).toString("hex")).toBe(expected("spare device"));
    }
  });

  it("gives every account its own keys", async () => {
    const [a, b] = [await recoveryKeys(zeros, "user1"), await recoveryKeys(zeros, "user2")];
    expect(toBase64(a.backup)).not.toBe(toBase64(b.backup));
  });

  it("is 12 words with a checksum, however it's typed", () => {
    const phrase = newPhrase();
    expect(phrase.split(" ")).toHaveLength(12);
    expect(newPhrase()).not.toBe(phrase);
    const numbered = phrase
      .split(" ")
      .map((word, i) => `${i + 1}. ${word.toUpperCase()}`)
      .join("\n");
    expect(cleanPhrase(numbered)).toBe(phrase);
    expect(isPhrase(numbered)).toBe(true);
    expect(isPhrase("abandon ".repeat(12))).toBe(false); // Wrong checksum
    expect(isPhrase("twelve words that are not from the list at all ok yes")).toBe(false);
  });

  it("opens the identity keys only for this phrase and this account", async () => {
    const secrets = { master: "m", selfSigning: "s", userSigning: "u" };
    const { seal } = await recoveryKeys(zeros, "user1");
    const sealed = await sealIdentity(secrets, seal, "user1");
    expect(await openIdentity(sealed, seal, "user1")).toEqual(secrets);
    expect(await openIdentity(sealed, seal, "user2")).toBeNull();
    expect(await openIdentity(sealed, (await recoveryKeys(legal, "user1")).seal, "user1")).toBeNull();
    expect(await openIdentity(sealed.replace("v1.", "v2."), seal, "user1")).toBeNull();
    expect(await openIdentity("junk", seal, "user1")).toBeNull();
  });
});

describe("the commitment", () => {
  const seal = async (id = "client-1") => {
    const { body, commitment } = await sealPayload(id, { type: "text", text: "héllo 👋" });
    return { body: JSON.parse(body) as { payload: string; key: string }, commitment };
  };

  it("is HMAC-SHA256 of the exact text, as the server computes it", async () => {
    const { body, commitment } = await seal();
    expect(body.payload).toBe('{"v":1,"id":"client-1","t":"text","text":"héllo 👋"}');
    const mac = createHmac("sha256", Buffer.from(body.key, "base64")).update(body.payload).digest("base64");
    expect(commitment).toBe(mac);
    // A new key each time, or equal messages would have equal commitments
    expect((await seal()).commitment).not.toBe(commitment);
  });

  it("is refused for another text, key, commitment or message", async () => {
    const { body, commitment } = await seal();
    const expected = { commitment, clientId: "client-1" };
    expect(await openPayload(body, expected)).toEqual({
      content: { type: "text", text: "héllo 👋" },
      proof: body,
    });
    const other = await seal();
    for (const [given, wanted] of [
      [{ ...body, payload: body.payload.replace("héllo", "hello") }, expected],
      [{ ...body, key: other.body.key }, expected],
      [body, { ...expected, commitment: other.commitment }],
      [body, { ...expected, clientId: "client-2" }],
      [{ payload: 1 }, expected],
      [null, expected],
    ] as const) {
      expect(await openPayload(given, wanted)).toBeNull();
    }
  });

  it("only accepts photos of a kind the app shows", async () => {
    const open = async (mime: string) => {
      const photo = { info: "{}", mime, w: 4, h: 3 };
      const { body, commitment } = await sealPayload("p", { type: "photo", photo });
      return openPayload(JSON.parse(body), { commitment, clientId: "p" });
    };
    expect((await open("image/webp"))?.content.type).toBe("photo");
    expect(await open("image/svg+xml")).toBeNull();
    expect(await open("text/html")).toBeNull();
  });
});
