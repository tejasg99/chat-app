import { randomUUID } from "node:crypto";
import { detectImageType, type ImageKind } from "../utils/imageType.ts";
import type { UploadResult } from "../types/index.ts";

/**
 * UPLOAD_DRIVER=memory: images live in this process, for local runs and E2E
 * without Cloudinary. Bounded so a long dev session can't grow without limit.
 */
const MAX_IMAGES = 200;
const images = new Map<string, { bytes: Buffer; kind: ImageKind }>();

const MIME: Record<ImageKind, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

/** Width and height from a PNG or GIF header; other formats report none. */
export const readImageSize = (buf: Buffer): { width: number; height: number } | null => {
  const kind = detectImageType(buf);
  if (kind === "png" && buf.length >= 24)
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (kind === "gif" && buf.length >= 10)
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  return null;
};

export const storeInMemory = (bytes: Buffer): UploadResult => {
  const kind = detectImageType(bytes);
  // The upload middleware has already checked the bytes; this guards direct callers
  if (!kind) throw new Error("Not an image");
  if (images.size >= MAX_IMAGES) images.delete(images.keys().next().value as string);

  const id = randomUUID();
  images.set(id, { bytes, kind });
  const size = readImageSize(bytes);
  return {
    // Relative to the web app, which proxies /api to this server
    url: `/api/uploads/memory/${id}`,
    publicId: `memory/${id}`,
    ...(size ?? {}),
    format: kind,
    bytes: bytes.length,
  };
};

export const readFromMemory = (id: string): { bytes: Buffer; mime: string } | null => {
  const image = images.get(id);
  return image ? { bytes: image.bytes, mime: MIME[image.kind] } : null;
};
