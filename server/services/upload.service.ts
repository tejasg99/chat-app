import { v2 as cloudinary } from "cloudinary";
import { env, features } from "../config/env.ts";
import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";
import type { StoredPhoto, UploadResult } from "../types/index.ts";
import { dropFromMemory, storeInMemory, storeSealedInMemory } from "./memoryUpload.service.ts";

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
// `isPrivate` files have no public address: Cloudinary serves them only to requests
// signed with our API secret (signedPhotoUrl below)
export const uploadImageService = async (
  fileBuffer: Buffer,
  folder: string = "chat-app",
  { isPrivate = false }: { isPrivate?: boolean } = {},
): Promise<UploadResult> => {
  assertUploadsEnabled();
  if (useMemory) return storeInMemory(fileBuffer, isPrivate);
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: "image",
        ...(isPrivate && { type: "authenticated" }),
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
          version: result.version,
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

// ─── Message photos ───────────────────────────────────────────────────────────

export const uploadPhotoService = async (fileBuffer: Buffer): Promise<StoredPhoto> => {
  const { publicId, version, format, width, height } = await uploadImageService(
    fileBuffer,
    "chat-app/messages",
    { isPrivate: true },
  );
  return {
    publicId,
    ...(version && { version }),
    ...(format && { format }),
    ...(width && height && { width, height }),
  };
};

const SEALED_FOLDER = "chat-app/sealed";

/** Whether the file at this id was encrypted in the browser. Cloudinary keeps those as "raw". */
export const isSealedPhoto = (publicId: string | undefined): boolean =>
  !!publicId?.startsWith(`${SEALED_FOLDER}/`);

/** Stores an encrypted photo exactly as it came (M15). */
export const uploadSealedPhotoService = async (fileBuffer: Buffer): Promise<StoredPhoto> => {
  assertUploadsEnabled();
  if (useMemory) return { publicId: storeSealedInMemory(fileBuffer) };
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      { folder: SEALED_FOLDER, resource_type: "raw", type: "authenticated" },
      (error, result) => {
        if (error || !result) {
          logger.error({ error }, "Cloudinary upload failed");
          return reject(new ApiError(500, "Image upload failed"));
        }
        resolve({ publicId: result.public_id, version: result.version });
      },
    );
    uploadStream.end(fileBuffer);
  });
};

/** The address this server fetches a private photo from. Works for good, so never send it out. */
export const signedPhotoUrl = ({ publicId, version, format }: StoredPhoto): string =>
  cloudinary.url(publicId!, {
    type: "authenticated",
    resource_type: isSealedPhoto(publicId) ? "raw" : "image",
    sign_url: true,
    secure: true,
    ...(version && { version }),
    ...(format && { format }),
  });

/**
 * Deletes a message photo's file. Throws when storage didn't confirm it, so the
 * deletion queue (services/photoDeletion.service.ts) can try again. A file that is
 * already gone counts as deleted.
 */
export const destroyPhoto = async (publicId: string): Promise<void> => {
  if (useMemory) return dropFromMemory(publicId);
  if (!features.uploads) return;
  // `invalidate` also clears the copies on Cloudinary's CDN
  const result: { result?: string } = await cloudinary.uploader.destroy(publicId, {
    type: "authenticated",
    invalidate: true,
    ...(isSealedPhoto(publicId) && { resource_type: "raw" }),
  });
  if (result?.result !== "ok" && result?.result !== "not found") {
    throw new Error(`Cloudinary answered "${result?.result ?? "nothing"}"`);
  }
};

/** Makes a public upload private (scripts/make-photos-private.ts). Returns its new version. */
export const makePhotoPrivate = async (
  publicId: string,
): Promise<{ version?: number; format?: string }> => {
  try {
    return await cloudinary.uploader.rename(publicId, publicId, {
      resource_type: "image",
      type: "upload",
      to_type: "authenticated",
      invalidate: true,
    });
  } catch (err) {
    // Moved by an earlier run that stopped before it could write that down
    try {
      return await cloudinary.api.resource(publicId, { type: "authenticated" });
    } catch {
      throw err;
    }
  }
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
