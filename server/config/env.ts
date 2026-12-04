import dotenv from "dotenv";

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

const googleClientId = optional("GOOGLE_CLIENT_ID");
const googleClientSecret = optional("GOOGLE_CLIENT_SECRET");
const port = parseInt(required("PORT", "5000"), 10);

const cloudinaryCloudName = optional("CLOUDINARY_CLOUD_NAME");
const cloudinaryApiKey = optional("CLOUDINARY_API_KEY");
const cloudinaryApiSecret = optional("CLOUDINARY_API_SECRET");

export const env = {
  port,
  nodeEnv: required("NODE_ENV", "development"),

  // ── Required: the app cannot run without these ──
  mongoUri: required("MONGODB_URI"),
  redisUrl: required("REDIS_URL"),
  redisToken: optional("REDIS_TOKEN"),
  jwtAccessSecret: required("JWT_ACCESS_SECRET"),
  jwtRefreshSecret: required("JWT_REFRESH_SECRET"),
  jwtAccessExpiresIn: required("JWT_ACCESS_EXPIRES_IN", "15m"),
  jwtRefreshExpiresIn: required("JWT_REFRESH_EXPIRES_IN", "7d"),

  clientUrl: required("CLIENT_URL", "http://localhost:3000"),
  mobileOrigins: optional("MOBILE_ORIGINS"),

  // ── Optional: Google OAuth (disabled unless id + secret are set) ──
  googleClientId,
  googleClientSecret,
  googleCallbackUrl:
    optional("GOOGLE_CALLBACK_URL") || `http://localhost:${port}/api/auth/google/callback`,

  // ── Optional: Cloudinary uploads (disabled unless all three are set) ──
  cloudinaryCloudName,
  cloudinaryApiKey,
  cloudinaryApiSecret,
} as const;

export const features = {
  googleAuth: Boolean(googleClientId && googleClientSecret),
  uploads: Boolean(cloudinaryCloudName && cloudinaryApiKey && cloudinaryApiSecret),
} as const;
