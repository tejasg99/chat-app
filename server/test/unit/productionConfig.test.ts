import { describe, expect, it } from "vitest";
import { productionProblems, type ProductionConfig } from "../../utils/productionConfig.ts";

const good: ProductionConfig = {
  jwtAccessSecret: "k7Qp2v9XwLr4Tz8Nm1Bc6Hd3Fj5Gs0Ya-Ue_Wi",
  clientUrl: "https://chat.example.com",
  allowedOrigins: ["https://chat.example.com", "capacitor://localhost"],
  cookieSecure: true,
  cookieSameSite: "lax",
  trustProxy: 2,
  socketTrustProxy: 1,
  socketHandshakesPerMinute: 120,
  webProxySecret: "Zx81-Qw3n_Lk7Rt5Vb2Ym9Pd4Hs6Jf0Gc1Ua",
  googleAuth: true,
  googleCallbackUrl: "https://chat.example.com/api/auth/google/callback",
  mailDriver: "mailjet",
  mailjetApiKey: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
  mailjetApiSecret: "f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3",
  mailFromEmail: "no-reply@chat.example.com",
  pwnedPasswordsCheck: true,
  twoFactorEncryptionKey: "Rk4-Tq9Lm2Wx7Pz1Vb8Nc3Hd6Fj0Gs5Ya_Ue",
};

describe("productionProblems", () => {
  it("accepts a real production config, including native app schemes", () => {
    expect(productionProblems(good)).toEqual([]);
  });

  it.each([
    ["short", "abc123"],
    ["the .env.example placeholder", "change_me_access_secret_change_me_access"],
    ["a test secret", "test-access-secret-test-access-secret-x"],
  ])("refuses a %s JWT secret", (_label, jwtAccessSecret) => {
    expect(productionProblems({ ...good, jwtAccessSecret })).toEqual([
      expect.stringContaining("JWT_ACCESS_SECRET"),
    ]);
  });

  it.each(["http://chat.example.com", "https://localhost:3000", "not a url"])(
    "refuses CLIENT_URL %s",
    (clientUrl) => {
      expect(productionProblems({ ...good, clientUrl })).toEqual([
        expect.stringContaining("CLIENT_URL"),
      ]);
    },
  );

  it("refuses plain-http and loopback web origins", () => {
    const problems = productionProblems({
      ...good,
      allowedOrigins: [...good.allowedOrigins, "http://preview.example.com", "https://127.0.0.1"],
    });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("http://preview.example.com");
    expect(problems[1]).toContain("https://127.0.0.1");
  });

  it("refuses insecure cookies, and SameSite=None without them", () => {
    expect(productionProblems({ ...good, cookieSecure: false, cookieSameSite: "none" })).toEqual([
      expect.stringContaining("COOKIE_SECURE"),
      expect.stringContaining("COOKIE_SAMESITE"),
    ]);
  });

  it("refuses TRUST_PROXY=true but accepts hop counts and named ranges", () => {
    expect(productionProblems({ ...good, trustProxy: true })).toEqual([
      expect.stringContaining("TRUST_PROXY"),
    ]);
    expect(productionProblems({ ...good, trustProxy: "loopback" })).toEqual([]);
  });

  it.each([
    ["missing", ""],
    ["short", "abc123"],
    ["reused JWT", good.jwtAccessSecret],
  ])("refuses a %s web proxy secret (S15)", (_label, webProxySecret) => {
    expect(productionProblems({ ...good, webProxySecret })).toEqual([
      expect.stringContaining("WEB_PROXY_SECRET"),
    ]);
  });

  it("checks the Google callback only when Google sign-in is on", () => {
    const localCallback = { googleCallbackUrl: "http://localhost:3000/api/auth/google/callback" };
    expect(productionProblems({ ...good, ...localCallback })).toEqual([
      expect.stringContaining("GOOGLE_CALLBACK_URL"),
    ]);
    expect(productionProblems({ ...good, ...localCallback, googleAuth: false })).toEqual([]);
  });

  it("needs real email delivery", () => {
    expect(productionProblems({ ...good, mailDriver: "console" })).toEqual([
      expect.stringContaining("MAIL_DRIVER"),
    ]);
    expect(productionProblems({ ...good, mailjetApiSecret: "" })).toEqual([
      expect.stringContaining("MAILJET_API_KEY"),
    ]);
    expect(productionProblems({ ...good, mailFromEmail: "no-reply@localhost" })).toEqual([
      expect.stringContaining("MAIL_FROM_EMAIL"),
    ]);
  });
});
