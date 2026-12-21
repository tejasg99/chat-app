/**
 * Settings that are fine on a laptop but unsafe on a public host. In production
 * the server refuses to start while any of these is wrong (config/env.ts), so a
 * missing secret or a stray localhost origin is caught at deploy, not by a user.
 */
export interface ProductionConfig {
  jwtAccessSecret: string;
  clientUrl: string;
  allowedOrigins: readonly string[];
  cookieSecure: boolean;
  cookieSameSite: "lax" | "strict" | "none";
  trustProxy: boolean | number | string;
  socketTrustProxy: boolean | number | string;
  socketHandshakesPerMinute: number;
  webProxySecret: string;
  googleAuth: boolean;
  googleCallbackUrl: string;
  mailDriver: "mailjet" | "console";
  mailjetApiKey: string;
  mailjetApiSecret: string;
  mailFromEmail: string;
  pwnedPasswordsCheck: boolean;
  twoFactorEncryptionKey: string;
}

const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER = /change[_-]?me|secret$|^test|^e2e/i;
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/** Hostname of an http(s) URL, or null when it isn't one */
const httpHost = (value: string): { protocol: string; hostname: string } | null => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
};

/** Everything wrong with this config for a production deploy; empty when it's fine. */
export const productionProblems = (config: ProductionConfig): string[] => {
  const problems: string[] = [];

  if (
    config.jwtAccessSecret.length < MIN_SECRET_LENGTH ||
    PLACEHOLDER.test(config.jwtAccessSecret)
  ) {
    problems.push(
      `JWT_ACCESS_SECRET must be a random value of at least ${MIN_SECRET_LENGTH} characters (e.g. \`openssl rand -base64 48\`)`,
    );
  }

  const client = httpHost(config.clientUrl);
  if (!client || client.protocol !== "https:" || LOOPBACK.test(client.hostname)) {
    problems.push("CLIENT_URL must be the web app's public https:// origin");
  }

  // Native apps use custom schemes (capacitor://localhost and the like): only web origins are checked
  for (const origin of config.allowedOrigins) {
    if (origin === config.clientUrl) continue; // reported above
    const url = httpHost(origin);
    if (url && (url.protocol !== "https:" || LOOPBACK.test(url.hostname))) {
      problems.push(
        `Allowed origin ${origin} is not a public https:// origin (CORS_ORIGINS / MOBILE_ORIGINS)`,
      );
    }
  }

  if (!config.cookieSecure) problems.push("COOKIE_SECURE must not be false in production");
  if (config.cookieSameSite === "none" && !config.cookieSecure) {
    problems.push("COOKIE_SAMESITE=none needs secure cookies");
  }

  // `true` trusts every X-Forwarded-For hop, so any client could pick its own IP for the rate limits
  if (config.trustProxy === true) {
    problems.push("TRUST_PROXY=true lets clients spoof their IP; use a hop count such as 1 or 2");
  }
  if (config.socketTrustProxy === true && config.trustProxy !== true) {
    problems.push("SOCKET_TRUST_PROXY=true lets clients spoof their IP; use a hop count such as 1");
  }
  if (config.socketHandshakesPerMinute === 0) {
    problems.push("SOCKET_HANDSHAKES_PER_MINUTE=0 turns the handshake limit off; set a number");
  }

  // Without it anyone can call the API host directly and invent an IP for the rate limits
  if (
    config.webProxySecret.length < MIN_SECRET_LENGTH ||
    PLACEHOLDER.test(config.webProxySecret) ||
    config.webProxySecret === config.jwtAccessSecret
  ) {
    problems.push(
      `WEB_PROXY_SECRET must be a random value of at least ${MIN_SECRET_LENGTH} characters, the same one the web app has, and not the JWT secret`,
    );
  }

  if (config.googleAuth) {
    const callback = httpHost(config.googleCallbackUrl);
    if (!callback || callback.protocol !== "https:" || LOOPBACK.test(callback.hostname)) {
      problems.push("GOOGLE_CALLBACK_URL must be a public https:// URL");
    }
  }

  // Verification and reset links are how accounts are proven: they have to really go out
  if (config.mailDriver !== "mailjet") {
    problems.push("MAIL_DRIVER must be mailjet in production");
  } else if (!config.mailjetApiKey || !config.mailjetApiSecret) {
    problems.push("MAILJET_API_KEY and MAILJET_API_SECRET must be set");
  }
  const from = config.mailFromEmail.split("@")[1] ?? "";
  if (!from.includes(".") || from === "localhost") {
    problems.push(
      "MAIL_FROM_EMAIL must be an address on your sending domain, validated in Mailjet",
    );
  }

  if (!config.pwnedPasswordsCheck) {
    problems.push("PWNED_PASSWORDS_CHECK must not be off in production");
  }

  // Two-step secrets are encrypted with it: a weak or shared key makes that pointless
  if (
    config.twoFactorEncryptionKey.length < MIN_SECRET_LENGTH ||
    PLACEHOLDER.test(config.twoFactorEncryptionKey) ||
    config.twoFactorEncryptionKey === config.jwtAccessSecret ||
    config.twoFactorEncryptionKey === config.webProxySecret
  ) {
    problems.push(
      `TWO_FACTOR_ENCRYPTION_KEY must be a random value of at least ${MIN_SECRET_LENGTH} characters, not used for anything else`,
    );
  }

  return problems;
};
