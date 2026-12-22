import multer from "multer";
import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../utils/ApiError.ts";
import { detectImageType, type ImageKind } from "../utils/imageType.ts";
import { BadImageError, stripMetadata } from "../utils/stripMetadata.ts";
import { requireFeature } from "./feature.middleware.ts";

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB

const MIME_OF: Record<ImageKind, string[]> = {
  jpeg: ["image/jpeg", "image/jpg"],
  png: ["image/png"],
  gif: ["image/gif"],
  webp: ["image/webp"],
};

const LABEL: Record<ImageKind, string> = { jpeg: "JPEG", png: "PNG", gif: "GIF", webp: "WEBP" };

const describe = (kinds: ImageKind[]) => kinds.map((k) => LABEL[k]).join(", ");

/**
 * Multer (memory storage: the buffer goes straight to Cloudinary) for one
 * image in `field`. Two checks: the declared MIME type, cheaply, before the
 * body is buffered; then the file's real bytes once it has been, because the
 * declared type is whatever the client says. What passes loses its metadata here,
 * so no upload route can forget to do it.
 */
const imageUpload = (field: string, kinds: ImageKind[]) => {
  const allowedMimes = kinds.flatMap((k) => MIME_OF[k]);

  const parse = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_SIZE, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (!allowedMimes.includes(file.mimetype)) {
        return cb(
          new ApiError(415, `Unsupported file type: ${file.mimetype}. Allowed: ${describe(kinds)}`),
        );
      }
      cb(null, true);
    },
  }).single(field);

  const verifyContent = (req: Request, _res: Response, next: NextFunction) => {
    if (!req.file) return next();
    const actual = detectImageType(req.file.buffer);
    const refuse = () =>
      next(new ApiError(415, `That file isn't a valid image. Allowed: ${describe(kinds)}`));
    if (!actual || !kinds.includes(actual)) return refuse();
    try {
      // Location, camera and the like never leave this process (S18)
      req.file.buffer = stripMetadata(req.file.buffer);
    } catch (err) {
      if (err instanceof BadImageError) return refuse();
      return next(err);
    }
    next();
  };

  return [requireFeature("uploads"), parse, verifyContent];
};

// For chat image messages
export const uploadChatImage = imageUpload("image", ["jpeg", "png", "gif", "webp"]);

// For user and group avatars (no GIF: Cloudinary's avatar preset doesn't take them)
export const uploadAvatar = imageUpload("avatar", ["jpeg", "png", "webp"]);

/** Exported for tests: the content check on its own, without the feature gate. */
export const _imageUploadForTests = imageUpload;
