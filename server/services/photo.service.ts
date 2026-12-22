import { Readable } from "node:stream";
import type { ReadableStream as WebStream } from "node:stream/web";
import { env } from "../config/env.ts";
import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";
import { isObjectId } from "../utils/objectId.ts";
import { photoUrl, type PhotoLink } from "../utils/photoUrl.ts";
import { ownMessagePhoto } from "../utils/avatarUrl.ts";
import { isBeforeHistory } from "../utils/serializers.ts";
import { findMessageById } from "../repositories/message.repository.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { isReportedMessage } from "../repositories/report.repository.ts";
import { loadAudience } from "./audience.service.ts";
import { signedPhotoUrl } from "./upload.service.ts";
import { readPrivateFromMemory } from "./memoryUpload.service.ts";
import type { IMessage } from "../types/index.ts";

/*
 * Message photos (S18). The files are private at Cloudinary. The API fetches them
 * and passes them on, because a signed Cloudinary address never expires: handing
 * one out would mean it works for good, for anyone. Here every view is checked, so
 * a link stops working the moment the message is deleted or its reader leaves.
 */

const notFound = () => new ApiError(404, "Photo not found");
const FETCH_TIMEOUT_MS = 15_000;

/** The message, if `viewerId` may see its photo right now. Else 404, whatever the reason. */
const requirePhoto = async ({ messageId, viewerId, scope }: PhotoLink): Promise<IMessage> => {
  if (!isObjectId(messageId) || !isObjectId(viewerId)) throw notFound();
  const [message, viewer] = await Promise.all([findMessageById(messageId), findUserById(viewerId)]);
  if (!message || message.type !== "image" || message.isDeleted) throw notFound();
  if (!viewer || viewer.isBlocked) throw notFound();

  if (scope === "report") {
    if (viewer.role !== "admin" || !(await isReportedMessage(messageId))) throw notFound();
    return message;
  }

  const audience = await loadAudience(message.chat.toString());
  if (
    !audience?.members.includes(viewerId) ||
    audience.request?.to === viewerId ||
    isBeforeHistory(message.createdAt, audience.historyFrom.get(viewerId))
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

export const openPhotoService = async (message: IMessage): Promise<PhotoFile> => {
  const { image } = message;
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
  const mime = res.headers.get("content-type") ?? "";
  if (!res.ok || !res.body || !/^image\/(jpeg|png|gif|webp|avif)$/.test(mime)) {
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
