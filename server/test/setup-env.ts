// Runs before any app module is imported, so config/env.ts sees these values.
// Third-party features (Google, Cloudinary) are left unset: tests run with them off.
process.env.NODE_ENV = "test";
process.env.MONGODB_URI = "mongodb://set-by-test-helpers";
process.env.REDIS_URL = "redis://localhost:6379"; // ioredis is mocked in test/setup.ts
process.env.JWT_ACCESS_SECRET = "test-access-secret";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
process.env.JWT_ACCESS_EXPIRES_IN = "15m";
process.env.JWT_REFRESH_EXPIRES_IN = "7d";
process.env.CLIENT_URL = "http://localhost:3000";
process.env.PRESENCE_GRACE_MS = "100";
// Tests never reach Have I Been Pwned; test/unit/pwnedPassword.test.ts stubs fetch instead
process.env.PWNED_PASSWORDS_CHECK = "off";
for (const key of [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
  "UPLOAD_DRIVER",
  "WEB_PROXY_SECRET",
  "TWO_FACTOR_ENCRYPTION_KEY",
  "MESSAGE_ENCRYPTION_KEY",
  "MESSAGE_ENCRYPTION_PREVIOUS_KEYS",
]) {
  delete process.env[key];
}
