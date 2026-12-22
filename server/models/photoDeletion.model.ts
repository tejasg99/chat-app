import mongoose, { Schema } from "mongoose";

/*
 * Photos waiting to be deleted from storage (services/photoDeletion.service.ts). A
 * deletion that fails, say while Cloudinary is down, stays here and is tried again
 * later instead of leaving the file at a working address for good.
 */
export interface IPhotoDeletion {
  publicId: string;
  attempts: number;
  /** Not tried again before this */
  nextAttemptAt: Date;
  lastError?: string;
  createdAt: Date;
}

const photoDeletionSchema = new Schema<IPhotoDeletion>(
  {
    publicId: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, required: true },
    lastError: { type: String, default: undefined },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

photoDeletionSchema.index({ publicId: 1 }, { unique: true });
photoDeletionSchema.index({ nextAttemptAt: 1 });

export const PhotoDeletion = mongoose.model<IPhotoDeletion>("PhotoDeletion", photoDeletionSchema);
