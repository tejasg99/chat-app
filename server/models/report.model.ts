import mongoose, { Schema } from "mongoose";
import type { IReport } from "../types/index.ts";

const evidenceSchema = new Schema(
  {
    messageId: { type: Schema.Types.ObjectId, required: true },
    sender: {
      type: new Schema({ _id: Schema.Types.ObjectId, name: String }, { _id: false }),
      required: true,
    },
    // "encrypted" is a message the reporter's device couldn't open or prove
    type: { type: String, enum: ["text", "image", "system", "encrypted"], required: true },
    content: { type: String, default: "" },
    // `content` is sealed at rest (utils/messageBox.ts); missing on copies from before that
    sealed: { type: Boolean, default: undefined },
    // A photo's file is kept at Cloudinary while this copy exists (photoDeletion.service.ts)
    image: {
      type: new Schema(
        { width: Number, height: Number, publicId: String, format: String, version: Number },
        { _id: false },
      ),
      default: undefined,
    },
    photoKey: {
      type: new Schema({ info: String, mime: String }, { _id: false }),
      default: undefined,
    },
    editedAt: { type: Date, default: undefined },
    sentAt: { type: Date, required: true },
    /** The message that was reported, not one of those before it */
    reported: { type: Boolean, default: false },
  },
  { _id: false },
);

const reportSchema = new Schema<IReport>(
  {
    reportedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Reporter is required"],
    },
    targetType: {
      type: String,
      enum: ["user", "message"],
      required: [true, "Report target type is required"],
    },
    targetId: {
      type: Schema.Types.ObjectId,
      required: [true, "Target ID is required"],
      // targetType is lowercase ("user"/"message"); model names are not
      ref: function (this: IReport) {
        return this.targetType === "message" ? "Message" : "User";
      },
    },
    reason: {
      type: String,
      enum: ["spam", "harassment", "hate_speech", "inappropriate_content", "other"],
      required: [true, "Report reason is required"],
    },
    description: {
      type: String,
      trim: true,
      maxlength: [500, "Description cannot exceed 500 characters"],
    },
    status: {
      type: String,
      enum: ["pending", "reviewed", "resolved", "dismissed"],
      default: "pending",
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // Message reports: the chat it was in
    chat: {
      type: Schema.Types.ObjectId,
      ref: "Chat",
      default: undefined,
    },
    // Message reports: a copy of the message and the 5 before it, as the reporter saw
    // them, so deleting or a timer can't take the evidence away (S23). Admins only.
    evidence: {
      type: [evidenceSchema],
      default: undefined,
    },
    // When it was resolved or dismissed
    closedAt: {
      type: Date,
      default: undefined,
    },
    // The evidence is deleted after this (services/sweeper.service.ts): 90 days after closing
    evidenceUntil: {
      type: Date,
      default: undefined,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

// ─── Indexes ──────────────────────────────────────────────────────────────────
reportSchema.index({ status: 1, createdAt: -1 });
reportSchema.index({ reportedBy: 1 });
reportSchema.index({ targetId: 1, targetType: 1 });
// Photo links for admins, and the photo deletion queue: which reports hold a copy of this
reportSchema.index({ "evidence.messageId": 1 }, { sparse: true });
reportSchema.index({ "evidence.image.publicId": 1 }, { sparse: true });
// Evidence past its retention
reportSchema.index({ evidenceUntil: 1 }, { sparse: true });

// ─── Prevent duplicate reports (same user reporting same target) ───────────────
reportSchema.index({ reportedBy: 1, targetId: 1, targetType: 1 }, { unique: true });

export const Report = mongoose.model<IReport>("Report", reportSchema);
