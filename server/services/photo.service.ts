import { Readable } from "node:stream";
import type { ReadableStream as WebStream } from "node:stream/web";
import { env } from "../config/env.ts";
import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";
import { isObjectId } from "../utils/objectId.ts";
import { photoUrl, type PhotoLink } from "../utils/photoUrl.ts";
import { ownMessagePhoto } from "../utils/avatarUrl.ts";
import { isVisibleTo } from "../utils/serializers.ts";
import { findMessageById } from "../repositories/message.repository.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { findEvidenceCopy } from "../repositories/report.repository.ts";
import { loadAudience, viewOf } from "./audience.service.ts";
import { isSealedPhoto, signedPhotoUrl } from "./upload.service.ts";
import { readPrivateFromMemory, SEALED_MIME } from "./memoryUpload.service.ts";
import type { IMessage } from "../types/index.ts";

/*
 * Message photos (S18). The files are private at Cloudinary. The API fetches them
 * and passes them on, because a signed Cloudinary address never expires: handing
 * one out would mean it works for good, for anyone. Here every view is checked, so
 * a link stops working the moment the message is deleted or its reader leaves.
 */

const notFound = () => new ApiError(404, "Photo not found");
const FETCH_TIMEOUT_MS = 15_000;

/** What serving a photo needs: where the file is */
export type PhotoSource = Pick<IMessage, "image" | "content"> & { _id: unknown };

/** The photo, if `viewerId` may see it right now. Else 404, whatever the reason. */
const requirePhoto = async ({ messageId, viewerId, scope }: PhotoLink): Promise<PhotoSource> => {
  if (!isObjectId(messageId) || !isObjectId(viewerId)) throw notFound();
  const viewer = await findUserById(viewerId);
  if (!viewer || viewer.isBlocked) throw notFound();

  // Admins see the copy kept with a report (S23), which outlives the message itself
  if (scope === "report") {
    if (viewer.role !== "admin") throw notFound();
    const copy = await findEvidenceCopy(messageId);
    if (!copy || copy.type !== "image" || !copy.image) throw notFound();
    return { _id: copy.messageId, image: copy.image, content: "" } as PhotoSource;
  }

  // Expired messages aren't found at all
  const message = await findMessageById(messageId);
  const isPhoto = message?.type === "image" || (message?.type === "encrypted" && !!message.image);
  if (!message || !isPhoto || message.isDeleted) throw notFound();
  const audience = await loadAudience(message.chat.toString());
  if (
    !audience?.members.includes(viewerId) ||
    audience.request?.to === viewerId ||
    // Deleted for them, or cleared, or from before they joined
    !isVisibleTo(message, viewOf(audience, viewerId))
  ) {
    throw notFound();
  }
  return message;
};

/** A new link for someone whose old one ran out. */
export const getPhotoUrlService = async (messageId: string, viewerId: string): Promise<string> => {
  const link: PhotoLink = { messageId, viewerId, scope: "member" };
  await requirePhoto(link);
  return photoUrl(link);
};

export interface PhotoFile {
  mime: string;
  length?: string;
  body: Readable;
}

/** Checks that the link's reader may still see the photo, without fetching it. */
export const checkPhotoService = requirePhoto;

export const openPhotoService = async (message: PhotoSource): Promise<PhotoFile> => {
  const { image } = message;
  // Encrypted in the browser: bytes to us, and never served as anything a page could run
  const sealed = isSealedPhoto(image?.publicId);
  if (image?.publicId?.startsWith("memory/")) {
    const file = readPrivateFromMemory(image.publicId);
    if (!file) throw notFound();
    return {
      mime: file.mime,
      length: String(file.bytes.length),
      body: Readable.from([file.bytes]),
    };
  }

  // Older photos are still public until migrate:photos has run. Only ever from our own
  // folder: long ago a client could put any address in here.
  const url = image?.publicId
    ? signedPhotoUrl(image)
    : ownMessagePhoto(message.content, env.cloudinaryCloudName)?.url;
  if (!url) throw notFound();

  let res: Response;
  try {
    res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    logger.warn({ err, messageId: String(message._id) }, "Couldn't fetch a photo");
    throw new ApiError(502, "Couldn't load this photo");
  }
  const mime = sealed ? SEALED_MIME : (res.headers.get("content-type") ?? "");
  if (!res.ok || !res.body || (!sealed && !/^image\/(jpeg|png|gif|webp|avif)$/.test(mime))) {
    logger.warn({ status: res.status, messageId: String(message._id) }, "Photo storage refused");
    await res.body?.cancel();
    if (res.status === 404) throw notFound();
    throw new ApiError(502, "Couldn't load this photo");
  }
  return {
    mime,
    // Describes the compressed body when there is one, which fetch has already undone
    length: res.headers.get("content-encoding")
      ? undefined
      : (res.headers.get("content-length") ?? undefined),
    body: Readable.fromWeb(res.body as unknown as WebStream),
  };
};
