import mongoose, { Schema, type Types } from "mongoose";

/*
 * The signed member lists of an encrypted group (M16, docs/encryption.md). Every change of
 * people or admins adds one, signed by an admin's device and naming the one before it, so
 * a server that adds someone on its own can't make members encrypt to them. All are kept:
 * a device that was away checks each step from the last one it knew.
 */
export interface IGroupRoster {
  chat: Types.ObjectId;
  /** 1, 2, 3… The unique index lets only one of two admins who sign at once win */
  epoch: number;
  /** JSON, kept exactly as it was signed (validations/roster.validation.ts) */
  body: string;
  signature: string;
  signer: Types.ObjectId;
  createdAt: Date;
}

const groupRosterSchema = new Schema<IGroupRoster>(
  {
    chat: { type: Schema.Types.ObjectId, ref: "Chat", required: true },
    epoch: { type: Number, required: true },
    body: { type: String, required: true },
    signature: { type: String, required: true },
    signer: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
groupRosterSchema.index({ chat: 1, epoch: 1 }, { unique: true });

export const GroupRoster = mongoose.model<IGroupRoster>("GroupRoster", groupRosterSchema);
