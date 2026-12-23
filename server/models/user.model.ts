import mongoose, { Schema } from "mongoose";
import bcrypt from "bcrypt";
import type { IUser } from "../types/index.ts";
import { deleteCache, userProfileCacheKey } from "../config/redis.ts";
import { logger } from "../utils/logger.ts";
import { PRIVACY_AUDIENCES } from "../utils/privacy.ts";

const userSchema = new Schema<IUser>(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
      minlength: [2, "Name must be at least 2 characters"],
      maxlength: [50, "Name cannot exceed 50 characters"],
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, "Please provide a valid email"],
    },
    password: {
      type: String,
      minlength: [6, "Password must be at least 6 characters"],
      select: false, // Never returned in queries by default
    },
    avatar: {
      type: String,
      default: "",
    },
    // Cloudinary id of an avatar uploaded here, so replacing it deletes exactly
    // that file. Unset for Google photos. Never derived from a URL.
    avatarPublicId: {
      type: String,
    },
    role: {
      type: String,
      enum: ["user", "admin"],
      default: "user",
    },
    isOnline: {
      type: Boolean,
      default: false,
    },
    lastSeen: {
      type: Date,
      default: Date.now,
    },
    googleId: {
      type: String,
    },
    // Someone proved they own this address: by following a verification or
    // reset link we emailed (services/accountEmail.service.ts), or through Google.
    emailVerified: {
      type: Boolean,
      default: false,
    },
    // Made by sign-up and not verified yet: password sign-in waits for the link,
    // so sign-up + sign-in can't be used to find out whether an address had an
    // account (S25). Cleared whenever emailVerified is set.
    pendingSignup: {
      type: Boolean,
    },
    isBlocked: {
      type: Boolean,
      default: false,
    },
    // Two-step sign-in (services/twoFactor.service.ts). The flag is public to its
    // owner; the secrets never leave the server and are encrypted (utils/secretBox.ts).
    twoFactorEnabled: {
      type: Boolean,
      default: false,
    },
    twoFactor: {
      type: new Schema(
        {
          /** Sealed base32 TOTP secret, once turned on */
          secret: { type: String },
          /** Sealed secret being set up, until a first code confirms it */
          pendingSecret: { type: String },
          pendingAt: { type: Date },
          /** Last time step a code was accepted for: each code works once */
          lastUsedStep: { type: Number },
          /** SHA-256 hashes of the unused recovery codes */
          recoveryCodes: { type: [String], default: undefined },
          enabledAt: { type: Date },
        },
        { _id: false },
      ),
      select: false,
    },
    // Hashes of the devices this account signed in from lately (services/device.service.ts)
    knownDevices: {
      type: [String],
      select: false,
      default: undefined,
    },
    blockedUsers: [
      {
        type: Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    // No defaults here: older accounts have no settings, so utils/privacy.ts holds them
    privacy: {
      type: new Schema(
        {
          lastSeen: { type: String, enum: PRIVACY_AUDIENCES },
          readReceipts: { type: Boolean },
          typing: { type: Boolean },
          messages: { type: String, enum: PRIVACY_AUDIENCES },
          groups: { type: String, enum: PRIVACY_AUDIENCES },
          findableByEmail: { type: Boolean },
          defaultTimer: { type: Number },
        },
        { _id: false },
      ),
      default: undefined,
    },
    // Encrypted chats are set up (services/crypto.service.ts)
    e2ee: {
      type: Boolean,
    },
    // ...and none of their devices still runs an app from before encrypted groups (M16)
    e2eeGroups: {
      type: Boolean,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

// User search by name. Never the email: a text index matches parts of an address, so
// "acme" would find jane@acme-corp.com (S22). A collection can have one text index, so
// the old one has to go first (npm run migrate:indexes) before this one can be built.
userSchema.index({ name: "text" }, { name: "user_name_text_index" });

// One account per Google login. Partial, so password accounts aren't indexed.
// Named, so it can be built beside the plain index older versions created.
userSchema.index(
  { googleId: 1 },
  {
    unique: true,
    partialFilterExpression: { googleId: { $type: "string" } },
    name: "google_id_unique",
  },
);

// "Who has blocked me?" (random matching skips them)
userSchema.index({ blockedUsers: 1 });

// ─── Pre-save: hash password ──────────────────────────────────────────────────
userSchema.pre("save", async function () {
  // Only hash if password was modified
  if (!this.isModified("password") || !this.password) return;
  this.password = await bcrypt.hash(this.password, 12);
});

// ─── Profile cache invalidation ───────────────────────────────────────────────
// Any write to a user clears their cached profile, whichever code path made
// it (profile edit, avatar, block list, presence, ban, Google link, delete).
// Doing it here rather than in services means a new write can't forget to.

const idsInFilter = (filter: Record<string, unknown>): string[] => {
  const raw = filter?._id as unknown;
  if (!raw) return [];
  if (typeof raw === "object" && raw !== null && "$in" in raw) {
    return ((raw as { $in: unknown[] }).$in ?? []).map(String);
  }
  return [String(raw)];
};

const clearProfileCache = async (ids: string[]): Promise<void> => {
  if (ids.length === 0) return;
  try {
    await deleteCache(...ids.map(userProfileCacheKey));
  } catch (err) {
    // The short TTL bounds how stale it can get
    logger.warn({ err, ids }, "Couldn't clear user profile cache");
  }
};

userSchema.post("save", async function () {
  await clearProfileCache([String(this._id)]);
});

userSchema.post(
  ["findOneAndUpdate", "updateOne", "updateMany", "findOneAndDelete", "deleteOne"],
  { query: true, document: false },
  async function () {
    await clearProfileCache(idsInFilter(this.getFilter()));
  },
);

export const User = mongoose.model<IUser>("User", userSchema);
