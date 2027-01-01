import mongoose, { Schema } from "mongoose";
import type { IMessage, IReaction } from "../types/index.ts";
import { looksSealed, MAX_SEALED_LENGTH } from "../utils/messageBox.ts";

const reactionSchema = new Schema<IReaction>(
  {
    emoji: {
      type: String,
      required: true,
    },
    reactedBy: [
      {
        type: Schema.Types.ObjectId,
        ref: "User",
      },
    ],
  },
  { _id: false }, // No separate _id for subdocuments
);

const systemUserSchema = new Schema(
  { user: { type: Schema.Types.ObjectId, ref: "User" }, name: String },
  { _id: false },
);

// Structured record of a group change; `content` holds a plain-text fallback
const systemSchema = new Schema(
  {
    event: { type: String, required: true },
    actor: { type: systemUserSchema, required: true },
    targets: { type: [systemUserSchema], default: [] },
    value: { type: String },
  },
  { _id: false },
);

const messageSchema = new Schema<IMessage>(
  {
    chat: {
      type: Schema.Types.ObjectId,
      ref: "Chat",
      required: [true, "Chat reference is required"],
    },
    sender: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Sender is required"],
    },
    content: {
      type: String,
      required: [
        function (this: { type?: string }) {
          return this.type !== "encrypted";
        },
        "Message content is required",
      ],
      trim: true,
      // Text is sealed before it's saved (utils/messageBox.ts), which makes it longer. What
      // people may write is held to 5000 characters where it arrives (validations/).
      validate: {
        validator: (v: unknown) =>
          typeof v !== "string" || v.length <= (looksSealed(v) ? MAX_SEALED_LENGTH : 5000),
        message: "Message cannot exceed 5000 characters",
      },
    },
    // `content` is sealed at rest (type "text"). Missing on rows from before that.
    sealed: {
      type: Boolean,
      default: undefined,
    },
    type: {
      type: String,
      enum: ["text", "image", "system", "encrypted"],
      default: "text",
    },
    // Type "encrypted" (M15): only the people in the chat can open it
    encrypted: {
      type: new Schema({ ciphertext: String, commitment: String }, { _id: false }),
      default: undefined,
    },
    replyTo: {
      type: Schema.Types.ObjectId,
      ref: "Message",
      default: null,
    },
    // Image messages: the size, so the client can reserve space before load, and where the
    // private file is (services/photo.service.ts)
    image: {
      type: new Schema(
        { width: Number, height: Number, publicId: String, format: String, version: Number },
        { _id: false },
      ),
      default: undefined,
    },
    reactions: {
      type: [reactionSchema],
      default: [],
    },
    readBy: [
      {
        type: Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    isDeleted: {
      type: Boolean,
      default: false,
    },
    // Deleted for everyone by a group admin rather than by the sender
    removedByAdmin: {
      type: Boolean,
      default: undefined,
    },
    // "Delete for me": people this message is no longer shown to. At most a group's 50.
    hiddenFor: {
      type: [{ type: Schema.Types.ObjectId, ref: "User" }],
      default: undefined,
    },
    // Disappearing messages: gone after this. Every read filters on it (utils/timer.ts),
    // services/sweeper.service.ts deletes it and its photo, and the TTL index is the net.
    expiresAt: {
      type: Date,
      default: undefined,
    },
    editedAt: {
      type: Date,
      default: null,
    },
    system: {
      type: systemSchema,
      default: undefined,
    },
    // Id the sending client made up for this message, so a retried send
    // returns the original instead of creating a duplicate
    clientId: {
      type: String,
      default: undefined,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

// ─── Indexes ──────────────────────────────────────────────────────────────────
// History pages and "newest message": a chat's messages by _id, newest first
messageSchema.index({ chat: 1, _id: -1 });
// Unread counts: a chat's messages after the reader's lastReadAt
messageSchema.index({ chat: 1, createdAt: -1 });
messageSchema.index({ sender: 1 });
// The sweeper's work list. Mongo also deletes a message an hour after it expired, in
// case the sweeper is down; that leaves its photo behind, which is why it's only a net.
messageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60 * 60 });
// The photo deletion queue asks whether a file is still used by a message
messageSchema.index({ "image.publicId": 1 }, { sparse: true });
// One message per (sender, clientId): retries are idempotent
messageSchema.index(
  { sender: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: "string" } } },
);

export const Message = mongoose.model<IMessage>("Message", messageSchema);
