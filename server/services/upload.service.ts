import { v2 as cloudinary } from "cloudinary";
import { env, features } from "../config/env.ts";
import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";
import type { UploadResult } from "../types/index.ts";
import { storeInMemory } from "./memoryUpload.service.ts";

const useMemory = env.uploadDriver === "memory";

// ─── Configure Cloudinary ─────────────────────────────────────────────────────
if (useMemory) {
  logger.warn("Image uploads kept in memory (UPLOAD_DRIVER=memory): development and tests only");
} else if (features.uploads) {
  cloudinary.config({
    cloud_name: env.cloudinaryCloudName,
    api_key: env.cloudinaryApiKey,
    api_secret: env.cloudinaryApiSecret,
  });
} else {
  logger.info("Image uploads disabled (CLOUDINARY_* not set)");
}

const assertUploadsEnabled = (): void => {
  if (!features.uploads) throw new ApiError(503, "Image uploads are not configured on this server");
};

// ─── Upload a buffer to Cloudinary ────────────────────────────────────────────
export const uploadImageService = async (
  fileBuffer: Buffer,
  folder: string = "chat-app",
): Promise<UploadResult> => {
  assertUploadsEnabled();
  if (useMemory) return storeInMemory(fileBuffer);
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: "image",
        allowed_formats: ["jpg", "jpeg", "png", "gif", "webp"],
        max_bytes: 5 * 1024 * 1024, // 5MB cap enforced on Cloudinary side too
        transformation: [
          // Auto-optimize quality and format for web delivery
          { quality: "auto", fetch_format: "auto" },
          // Cap dimensions while preserving aspect ratio
          { width: 1920, height: 1080, crop: "limit" },
        ],
      },
      (error, result) => {
        if (error || !result) {
          logger.error({ error }, "Cloudinary upload failed");
          return reject(new ApiError(500, "Image upload failed"));
        }
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          width: result.width,
          height: result.height,
          format: result.format,
          bytes: result.bytes,
        });
      },
    );

    uploadStream.end(fileBuffer);
  });
};

// ─── Upload avatar specifically ───────────────────────────────────────────────
export const uploadAvatarService = async (fileBuffer: Buffer): Promise<UploadResult> => {
  assertUploadsEnabled();
  if (useMemory) return storeInMemory(fileBuffer);
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: "chat-app/avatars",
        resource_type: "image",
        allowed_formats: ["jpg", "jpeg", "png", "webp"],
        transformation: [
          // Avatars are always square and capped at 400px
          { width: 400, height: 400, crop: "fill", gravity: "face" },
          { quality: "auto", fetch_format: "auto" },
        ],
      },
      (error, result) => {
        if (error || !result) {
          logger.error({ error }, "Cloudinary avatar upload failed");
          return reject(new ApiError(500, "Avatar upload failed"));
        }
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          width: result.width,
          height: result.height,
          format: result.format,
          bytes: result.bytes,
        });
      },
    );

    uploadStream.end(fileBuffer);
  });
};

// ─── Delete an image from Cloudinary ─────────────────────────────────────────
/**
 * Deletes an avatar that was replaced, or whose owner is gone. Takes the public
 * id stored when we uploaded it, never one worked out from a URL: URLs can name
 * other people's photos (S12). Best effort: a failure is logged and never fails
 * the request.
 */
export const discardImage = async (publicId: string | undefined | null): Promise<void> => {
  if (!publicId || !features.uploads || useMemory) return;
  try {
    await cloudinary.uploader.destroy(publicId);
  } catch (err) {
    logger.warn({ err, publicId }, "Couldn't delete replaced image from Cloudinary");
  }
};
