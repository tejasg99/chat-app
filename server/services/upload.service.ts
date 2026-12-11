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
export const deleteImageService = async (publicId: string): Promise<void> => {
  assertUploadsEnabled();
  if (useMemory) return;
  await cloudinary.uploader.destroy(publicId);
};

/** Folders whose images belong to one owner and can be deleted when replaced */
const OWNED_FOLDERS = ["chat-app/avatars/", "chat-app/group-avatars/"];

/**
 * The Cloudinary public id of one of our own owned images, or null for
 * anything else (Google avatars, other clouds, chat images, empty strings).
 *   https://res.cloudinary.com/<cloud>/image/upload/[<transforms>/][v123/]chat-app/avatars/abc.jpg
 *   → chat-app/avatars/abc
 */
export const ownedPublicIdFromUrl = (url: string | undefined | null): string | null => {
  if (!url || !env.cloudinaryCloudName) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== "res.cloudinary.com") return null;
  const prefix = `/${env.cloudinaryCloudName}/image/upload/`;
  if (!parsed.pathname.startsWith(prefix)) return null;

  const rest = decodeURIComponent(parsed.pathname.slice(prefix.length));
  const start = rest.indexOf("chat-app/");
  if (start === -1) return null;
  const path = rest.slice(start);
  if (!OWNED_FOLDERS.some((f) => path.startsWith(f))) return null;
  return path.replace(/\.[a-z0-9]+$/i, "");
};

/**
 * Deletes a replaced avatar from Cloudinary. Best effort: a failure is logged
 * and never fails the request that replaced it.
 */
export const discardOwnedImage = async (url: string | undefined | null): Promise<void> => {
  if (!features.uploads || useMemory) return;
  const publicId = ownedPublicIdFromUrl(url);
  if (!publicId) return;
  try {
    await cloudinary.uploader.destroy(publicId);
  } catch (err) {
    logger.warn({ err, publicId }, "Couldn't delete replaced image from Cloudinary");
  }
};
