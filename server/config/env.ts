import dotenv from "dotenv";
import { parseDurationSeconds } from "../utils/duration.ts";
import { buildAllowedOrigins, lanAddresses } from "../utils/origins.ts";

// Tests set their own env (see test/setup-env.ts) and must never pick up a developer's .env
if (process.env.NODE_ENV !== "test") dotenv.config();

const required = (key: string, fallback?: string): string => {
  const value = process.env[key] || fallback;
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
};

const optional = (key: string): string => process.env[key] ?? "";

/** "true"/"false", a hop count, or an Express trust-proxy string like "loopback" */
const parseTrustProxy = (value: string): boolean | number | string => {
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
};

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
  /** Origins for CORS and the socket handshake (see utils/origins.ts) */
  allowedOrigins: buildAllowedOrigins({
    clientUrl,
    extra: optional("MOBILE_ORIGINS"),
    development: nodeEnv === "development",
    addresses: nodeEnv === "development" ? lanAddresses() : [],
  }),

  /**
   * How long a user with no open sockets still counts as online, so a page
   * reload or a brief network drop doesn't flash "offline" to their contacts.
   */
  presenceGraceMs: parseInt(optional("PRESENCE_GRACE_MS") || "5000", 10),

  // ── Cookies & proxies ──
  /** Secure (HTTPS-only) cookies. Defaults to on in production; override with COOKIE_SECURE. */
  cookieSecure: (optional("COOKIE_SECURE") || String(nodeEnv === "production")) === "true",
  /**
   * Express "trust proxy", so req.ip is the browser's address when the API sits
   * behind the Next.js /api rewrite or a load balancer. Defaults to loopback only.
   */
  trustProxy: parseTrustProxy(optional("TRUST_PROXY") || "loopback"),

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
} as const;

export const features = {
  googleAuth: Boolean(googleClientId && googleClientSecret),
  uploads:
    uploadDriver === "memory" ||
    Boolean(cloudinaryCloudName && cloudinaryApiKey && cloudinaryApiSecret),
} as const;
