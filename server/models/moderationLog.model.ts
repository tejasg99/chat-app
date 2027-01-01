import mongoose, { Schema, Types } from "mongoose";

/*
 * Who did what to whom, and why (S33). Append-only: the app has no way to change
 * or remove an entry, and the model refuses updates and deletes, so a moderator
 * can't quietly rewrite their own history from inside the app.
 */

export type ModerationAction =
  | "user_banned"
  | "user_unbanned"
  | "report_status_changed"
  | "reporter_revealed"
  /** Read a chat's messages (services/adminChat.service.ts) */
  | "chat_viewed"
  /** Listed someone's chats */
  | "user_chats_viewed";

export type ModerationTarget = "user" | "report" | "chat";

export interface IModerationLog {
  _id: Types.ObjectId;
  actor: Types.ObjectId;
  /** The moderator's name when they acted */
  actorName: string;
  action: ModerationAction;
  targetType: ModerationTarget;
  targetId: Types.ObjectId;
  /** A readable name for the target when it happened (the user's name, the report's reason) */
  targetLabel: string;
  /** Why, in the moderator's words */
  reason: string;
  /** e.g. "pending → resolved" */
  detail?: string;
  createdAt: Date;
}

const moderationLogSchema = new Schema<IModerationLog>(
  {
    actor: { type: Schema.Types.ObjectId, ref: "User", required: true },
    actorName: { type: String, required: true },
    action: {
      type: String,
      enum: [
        "user_banned",
        "user_unbanned",
        "report_status_changed",
        "reporter_revealed",
        "chat_viewed",
        "user_chats_viewed",
      ],
      required: true,
    },
    targetType: { type: String, enum: ["user", "report", "chat"], required: true },
    targetId: { type: Schema.Types.ObjectId, required: true },
    targetLabel: { type: String, default: "" },
    reason: { type: String, default: "", maxlength: 500 },
    detail: { type: String, maxlength: 200 },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

moderationLogSchema.index({ createdAt: -1 });
moderationLogSchema.index({ targetId: 1, createdAt: -1 });

const refuse = () => {
  throw new Error("The moderation log is append-only");
};
for (const op of [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "findOneAndReplace",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
] as const) {
  moderationLogSchema.pre(op, refuse);
}
moderationLogSchema.pre("save", function () {
  if (!this.isNew) refuse();
});

export const ModerationLog = mongoose.model<IModerationLog>("ModerationLog", moderationLogSchema);
