import dotenv from "dotenv";
import { parseDurationSeconds } from "../utils/duration.ts";
import { buildAllowedOrigins, lanAddresses } from "../utils/origins.ts";
import { productionProblems } from "../utils/productionConfig.ts";
import { socketTrustFor } from "../utils/clientIp.ts";

// Tests set their own env (see test/setup-env.ts) and must never pick up a developer's .env
if (process.env.NODE_ENV !== "test") dotenv.config({ quiet: true });

const required = (key: string, fallback?: string): string => {
  const value = process.env[key] || fallback;
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
};

const optional = (key: string): string => process.env[key] ?? "";

const parseSameSite = (value: string): "lax" | "strict" | "none" => {
  if (value === "lax" || value === "strict" || value === "none") return value;
  throw new Error(`COOKIE_SAMESITE must be "lax", "strict" or "none", got "${value}"`);
};

/** "true"/"false", a hop count, or an Express trust-proxy string like "loopback" */
const parseTrustProxy = (value: string): boolean | number | string => {
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
};

const trustProxy = parseTrustProxy(optional("TRUST_PROXY") || "loopback");
const socketTrustProxy = optional("SOCKET_TRUST_PROXY")
  ? parseTrustProxy(optional("SOCKET_TRUST_PROXY"))
  : socketTrustFor(trustProxy);

const socketHandshakesPerMinute = Number(optional("SOCKET_HANDSHAKES_PER_MINUTE") || "120");
if (!Number.isInteger(socketHandshakesPerMinute) || socketHandshakesPerMinute < 0) {
  throw new Error("SOCKET_HANDSHAKES_PER_MINUTE must be a whole number, or 0 for no limit");
}

const googleClientId = optional("GOOGLE_CLIENT_ID");
const googleClientSecret = optional("GOOGLE_CLIENT_SECRET");
const port = parseInt(required("PORT", "5000"), 10);
const nodeEnv = required("NODE_ENV", "development");
const clientUrl = required("CLIENT_URL", "http://localhost:3000");

const cloudinaryCloudName = optional("CLOUDINARY_CLOUD_NAME");
const cloudinaryApiKey = optional("CLOUDINARY_API_KEY");
const cloudinaryApiSecret = optional("CLOUDINARY_API_SECRET");

/**
 * Where uploaded images go: "cloudinary" (default) or "memory". Memory keeps the bytes in this
 * process and serves them from /api/uploads/memory/:id, for local runs and E2E without Cloudinary.
 */
const uploadDriver = optional("UPLOAD_DRIVER") || "cloudinary";
if (uploadDriver !== "cloudinary" && uploadDriver !== "memory") {
  throw new Error(`UPLOAD_DRIVER must be "cloudinary" or "memory", got "${uploadDriver}"`);
}
if (uploadDriver === "memory" && nodeEnv === "production") {
  throw new Error("UPLOAD_DRIVER=memory is for development and tests only");
}

/**
 * How email goes out: "mailjet" sends through Mailjet's Send API; "console" logs each
 * message and keeps the last few in memory (services/mail.service.ts), for local runs,
 * tests and E2E. Defaults to console outside production; production must use mailjet.
 */
const mailDriver = optional("MAIL_DRIVER") || (nodeEnv === "production" ? "mailjet" : "console");
if (mailDriver !== "mailjet" && mailDriver !== "console") {
  throw new Error(`MAIL_DRIVER must be "mailjet" or "console", got "${mailDriver}"`);
}

export const env = {
  port,
  nodeEnv,

  // ── Required: the app cannot run without these ──
  mongoUri: required("MONGODB_URI"),
  redisUrl: required("REDIS_URL"),
  redisToken: optional("REDIS_TOKEN"),
  jwtAccessSecret: required("JWT_ACCESS_SECRET"),
  /** Lifetime of an access token (JWT_ACCESS_EXPIRES_IN, e.g. 15m) */
  accessTokenTtlSeconds: parseDurationSeconds(required("JWT_ACCESS_EXPIRES_IN", "15m")),
  /** Idle lifetime of a session: each refresh pushes its expiry this far out */
  refreshTokenTtlSeconds: parseDurationSeconds(required("JWT_REFRESH_EXPIRES_IN", "7d")),

  clientUrl,
  mobileOrigins: optional("MOBILE_ORIGINS"),
  /**
   * Origins for CORS and the socket handshake (see utils/origins.ts): CLIENT_URL,
   * plus CORS_ORIGINS (other web origins, e.g. a second domain) and MOBILE_ORIGINS
   * (native app schemes), both comma-separated.
   */
  allowedOrigins: buildAllowedOrigins({
    clientUrl,
    extra: [optional("CORS_ORIGINS"), optional("MOBILE_ORIGINS")].join(","),
    development: nodeEnv === "development",
    addresses: nodeEnv === "development" ? lanAddresses() : [],
  }),

  /**
   * How long a user with no open sockets still counts as online, so a page
   * reload or a brief network drop doesn't flash "offline" to their contacts.
   */
  presenceGraceMs: parseInt(optional("PRESENCE_GRACE_MS") || "5000", 10),

  /**
   * How often one node clears out disappearing messages, photo deletions that are due
   * and report evidence past its retention (services/sweeper.service.ts). 0 turns it off.
   */
  sweepIntervalMs: parseInt(optional("SWEEP_INTERVAL_MS") || "30000", 10),
  /**
   * Lets a chat's disappearing-message timer be 10 seconds, for E2E. Never in production.
   */
  shortTimers: nodeEnv !== "production" && optional("SHORT_TIMERS") === "on",

  /**
   * New direct chats start encrypted when both people have encrypted chats set up. "off"
   * leaves it to them to turn on in each chat. Chats already encrypted stay that way.
   */
  encryptNewDms: (optional("ENCRYPT_NEW_DMS") || "on") !== "off",
  /** The same for new groups, once everyone in them has it set up (M16) */
  encryptNewGroups: (optional("ENCRYPT_NEW_GROUPS") || "on") !== "off",

  // ── Cookies & proxies ──
  /** Secure (HTTPS-only) cookies. Defaults to on in production; override with COOKIE_SECURE. */
  cookieSecure: (optional("COOKIE_SECURE") || String(nodeEnv === "production")) === "true",
  /**
   * SameSite for the auth cookies. "lax" fits the default topology, where the browser
   * reaches the API through the web app's /api rewrite, so the cookies are first-party.
   * "none" (with secure cookies) only if the browser calls a different site's API directly.
   */
  cookieSameSite: parseSameSite(optional("COOKIE_SAMESITE") || "lax"),
  /**
   * Express "trust proxy", so req.ip is the browser's address when the API sits
   * behind the Next.js /api rewrite or a load balancer. Defaults to loopback only.
   */
  trustProxy,
  /**
   * The same for the socket handshake, which reaches the API host directly: one hop
   * fewer than TRUST_PROXY when that is a count, unless SOCKET_TRUST_PROXY says otherwise.
   */
  socketTrustProxy,
  /** Socket handshakes one IP address may make per minute, and in one burst. 0: no limit */
  socketHandshakesPerMinute,
  /**
   * Shared with the web app, which adds it to every /api request it proxies. When
   * set, REST calls without it are refused (middlewares/webProxy.middleware.ts).
   */
  webProxySecret: optional("WEB_PROXY_SECRET"),

  // ── Optional: Google OAuth (disabled unless id + secret are set) ──
  googleClientId,
  googleClientSecret,
  // Defaults to the web app's /api rewrite so the session cookie lands first-party
  googleCallbackUrl: optional("GOOGLE_CALLBACK_URL") || `${clientUrl}/api/auth/google/callback`,
  /** Deep link the native app opens with a one-time code after Google sign-in */
  mobileAuthRedirect: optional("MOBILE_AUTH_REDIRECT") || "chat2vent://auth/success",

  // ── Optional: Cloudinary uploads (disabled unless all three are set) ──
  cloudinaryCloudName,
  cloudinaryApiKey,
  cloudinaryApiSecret,
  uploadDriver: uploadDriver as "cloudinary" | "memory",

  // ── Email (verification, password reset, sign-in alerts) ──
  mailDriver: mailDriver as "mailjet" | "console",
  mailjetApiKey: optional("MAILJET_API_KEY"),
  mailjetApiSecret: optional("MAILJET_API_SECRET"),
  /** Validates the request at Mailjet without delivering it: for checking credentials */
  mailjetSandbox: optional("MAILJET_SANDBOX") === "true",
  /** Must be a sender (or on a domain) validated in Mailjet */
  mailFromEmail: optional("MAIL_FROM_EMAIL") || "no-reply@localhost",
  mailFromName: optional("MAIL_FROM_NAME") || "Chat2Vent",

  // ── Account security ──
  /**
   * New passwords are checked against Have I Been Pwned's range API (only the first 5
   * characters of the SHA-1 leave the server). "off" skips it, for tests and offline work.
   */
  pwnedPasswordsCheck: (optional("PWNED_PASSWORDS_CHECK") || "on") !== "off",
  /**
   * Encrypts two-step sign-in secrets at rest. Required in production. Elsewhere a key is
   * derived from JWT_ACCESS_SECRET, so changing that secret there turns two-step off.
   */
  twoFactorEncryptionKey: optional("TWO_FACTOR_ENCRYPTION_KEY"),
  /**
   * Seals the text of messages in chats that aren't end-to-end encrypted (utils/messageBox.ts).
   * Optional: derived from TWO_FACTOR_ENCRYPTION_KEY (else JWT_ACCESS_SECRET) when unset.
   * Whichever it is, never drop it: keep it in MESSAGE_ENCRYPTION_PREVIOUS_KEYS when changing it.
   */
  messageEncryptionKey: optional("MESSAGE_ENCRYPTION_KEY"),
  messageEncryptionPreviousKeys: optional("MESSAGE_ENCRYPTION_PREVIOUS_KEYS")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean),
} as const;

export const features = {
  googleAuth: Boolean(googleClientId && googleClientSecret),
  uploads:
    uploadDriver === "memory" ||
    Boolean(cloudinaryCloudName && cloudinaryApiKey && cloudinaryApiSecret),
} as const;

// Refuse to start a production server with development settings (see utils/productionConfig.ts)
if (env.nodeEnv === "production") {
  const problems = productionProblems({ ...env, googleAuth: features.googleAuth });
  if (problems.length) {
    throw new Error(`Unsafe production config:\n  - ${problems.join("\n  - ")}`);
  }
}
