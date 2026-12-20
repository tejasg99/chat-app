import mongoose, { Schema, Types } from "mongoose";

export type SessionPlatform = "web" | "mobile";

/**
 * One document per signed-in device. The refresh token is `<sessionId>.<secret>`;
 * only a SHA-256 of the secret is stored. Every refresh rotates the secret.
 */
export interface ISession {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  tokenHash: string;
  /** Hash of the secret this one replaced, accepted briefly to absorb refresh races */
  prevTokenHash?: string;
  rotatedAt?: Date;
  platform: SessionPlatform;
  userAgent: string;
  ip: string;
  lastUsedAt: Date;
  /**
   * Sliding expiry: pushed forward on every refresh, but never past 90 days after
   * sign-in (S31). A TTL index deletes the doc afterwards.
   */
  expiresAt: Date;
  /** Last time the person proved who they are again in this session (password or Google) */
  reauthAt?: Date;
  /** The session passed two-step sign-in, or turned it on (needed for admin tools) */
  twoFactorAt?: Date;
  revokedAt?: Date;
  revokedReason?:
    | "logout"
    | "logout_all"
    | "revoked"
    | "reuse"
    | "password_change"
    | "banned"
    | "account_deleted"
    | "google_claim"
    | "password_reset"
    | "two_factor_change";
  createdAt: Date;
  updatedAt: Date;
}

const sessionSchema = new Schema<ISession>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    tokenHash: { type: String, required: true },
    prevTokenHash: { type: String },
    rotatedAt: { type: Date },
    platform: { type: String, enum: ["web", "mobile"], default: "web" },
    userAgent: { type: String, default: "" },
    ip: { type: String, default: "" },
    lastUsedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date },
    reauthAt: { type: Date },
    twoFactorAt: { type: Date },
    revokedReason: { type: String },
  },
  { timestamps: true, versionKey: false },
);

// Mongo removes sessions once they expire
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Session = mongoose.model<ISession>("Session", sessionSchema);
