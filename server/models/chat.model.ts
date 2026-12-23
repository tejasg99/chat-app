import mongoose, { Schema } from "mongoose";
import type { IChat } from "../types/index.ts";

const chatSchema = new Schema<IChat>(
  {
    type: {
      type: String,
      enum: ["direct", "group"],
      required: [true, "Chat type is required"],
    },
    name: {
      type: String,
      trim: true,
      maxlength: [100, "Group name cannot exceed 100 characters"],
      // Required only for group chats — enforced at service layer
    },
    avatar: {
      type: String,
      default: "",
    },
    // Cloudinary id of the group photo (see user.model.ts)
    avatarPublicId: {
      type: String,
    },
    members: [
      {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
      },
    ],
    admins: [
      {
        type: Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    lastMessage: {
      type: Schema.Types.ObjectId,
      ref: "Message",
      default: null,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    // Direct chats only: the two member ids, sorted and joined ("a:b"). A
    // unique index on it means two people can only ever have one DM, even
    // when both start it at the same moment (S8).
    directKey: {
      type: String,
      default: undefined,
    },
    // A first message to a stranger waits here until they accept (services/request.service.ts)
    request: {
      type: new Schema(
        {
          from: { type: Schema.Types.ObjectId, ref: "User", required: true },
          to: { type: Schema.Types.ObjectId, ref: "User", required: true },
          count: { type: Number, default: 0 },
          declinedAt: { type: Date },
        },
        { _id: false },
      ),
      default: undefined,
    },
    invites: {
      type: [
        new Schema(
          {
            user: { type: Schema.Types.ObjectId, ref: "User", required: true },
            by: { type: Schema.Types.ObjectId, ref: "User", required: true },
            at: { type: Date, required: true },
          },
          { _id: false },
        ),
      ],
      default: undefined,
    },
    hideHistory: {
      type: Boolean,
      default: undefined,
    },
    // Disappearing messages: seconds each new message lives (utils/timer.ts). Missing is off.
    disappearAfter: {
      type: Number,
      default: undefined,
    },
    // Every message from then on is encrypted (M15, groups M16)
    encryptedAt: {
      type: Date,
      default: undefined,
    },
    // Encrypted groups: number of the current signed member list (groupRoster.model.ts)
    epoch: {
      type: Number,
      default: undefined,
    },
    // Encrypted groups: name and photo, which take the place of `name` and `avatar`
    profile: {
      type: new Schema(
        {
          ciphertext: { type: String, required: true },
          by: { type: Schema.Types.ObjectId, ref: "User", required: true },
          image: {
            type: new Schema({ publicId: String, version: Number }, { _id: false }),
            default: undefined,
          },
        },
        { _id: false },
      ),
      default: undefined,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

/** The key that makes a pair's direct chat unique: both ids, sorted. */
export const directKeyFor = (userA: string, userB: string): string =>
  [String(userA), String(userB)].sort().join(":");

// ─── Indexes ──────────────────────────────────────────────────────────────────
// The chat list: a user's active chats, newest activity first. Also serves
// every other "chats this user is in" lookup (members is the prefix).
chatSchema.index({ members: 1, isActive: 1, updatedAt: -1 });
// "Which groups am I invited to?"
chatSchema.index({ "invites.user": 1 }, { sparse: true });
// One direct chat per pair. Partial, so groups (and DMs from before the key
// existed, until scripts/backfill-direct-keys.ts runs) aren't indexed.
chatSchema.index(
  { directKey: 1 },
  { unique: true, partialFilterExpression: { directKey: { $type: "string" } } },
);

export const Chat = mongoose.model<IChat>("Chat", chatSchema);
