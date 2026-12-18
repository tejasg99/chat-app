import mongoose, { Schema, Types } from "mongoose";

export type AuthTokenPurpose = "verify_email" | "reset_password";

/**
 * A single-use link token sent by email. Only a SHA-256 of the token is stored,
 * so a database leak gives nobody a working link. Each token is bound to the
 * address it was sent to: if the account's email changes, old links stop working.
 */
export interface IAuthToken {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  purpose: AuthTokenPurpose;
  tokenHash: string;
  email: string;
  expiresAt: Date;
  createdAt: Date;
}

const authTokenSchema = new Schema<IAuthToken>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    purpose: { type: String, enum: ["verify_email", "reset_password"], required: true },
    tokenHash: { type: String, required: true, unique: true },
    email: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

// Mongo removes expired tokens; every lookup also checks expiresAt, since the TTL job runs about once a minute
authTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
// "How many links did this account get lately?" and "drop every link of this kind"
authTokenSchema.index({ user: 1, purpose: 1, createdAt: -1 });

export const AuthToken = mongoose.model<IAuthToken>("AuthToken", authTokenSchema);
