import { pipeline } from "node:stream/promises";
import { Request, Response } from "express";
import {
  checkPhotoService,
  getPhotoUrlService,
  openPhotoService,
} from "../services/photo.service.ts";
import { findGroupPhoto } from "../services/chat.service.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";
import { readPhotoUrl } from "../utils/photoUrl.ts";

// ─── GET /api/photos/:messageId?v=&e=&s= — The photo itself ──────────────────
// No access token: an <img> can't send one. The signed link says who it's for.
export const getPhoto = asyncHandler(async (req: Request, res: Response) => {
  // Refusals too: the same link may work again (a request was accepted)
  res.set("Cache-Control", "private, no-store");
  const link = readPhotoUrl(String(req.params.messageId), req.query);
  if (!link) throw new ApiError(404, "Photo not found");
  const message = await checkPhotoService(link);

  // Browsers keep the photo but ask before each use, which is what lets a deleted
  // one disappear. A message's photo never changes, so its id says it's the same.
  const etag = `"${link.messageId}"`;
  res.set({ "Cache-Control": "private, no-cache", ETag: etag });
  if (req.get("if-none-match") === etag) {
    res.status(304).end();
    return;
  }

  let file: Awaited<ReturnType<typeof openPhotoService>>;
  try {
    file = await openPhotoService(message);
  } catch (err) {
    res.removeHeader("ETag");
    res.set("Cache-Control", "private, no-store");
    throw err;
  }
  await sendFile(res, file);
});

const sendFile = async (
  res: Response,
  file: Awaited<ReturnType<typeof openPhotoService>>,
): Promise<void> => {
  res.type(file.mime);
  // An encrypted photo opened as a page is a download, not something to display
  if (!file.mime.startsWith("image/")) res.set("Content-Disposition", "attachment");
  if (file.length) res.set("Content-Length", file.length);
  try {
    await pipeline(file.body, res);
  } catch (err) {
    // The headers are out, so there is no error to send. Usually the reader just left.
    logger.debug({ err }, "Photo stream ended early");
    res.destroy();
  }
};

// ─── GET /api/chats/:chatId/photo — An encrypted group's photo (M16) ─────────
// Bytes only its members can open, so the app fetches them itself, signed in as usual
export const getGroupPhoto = asyncHandler(async (req: Request, res: Response) => {
  res.set("Cache-Control", "private, no-store");
  const chatId = String(req.params.chatId);
  const image = await findGroupPhoto(chatId, req.user!._id.toString());
  await sendFile(res, await openPhotoService({ _id: chatId, image, content: "" }));
});

// ─── GET /api/messages/:messageId/photo — A new link, when the old one ran out ─
export const getPhotoUrl = asyncHandler(async (req: Request, res: Response) => {
  const url = await getPhotoUrlService(String(req.params.messageId), req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Photo link", { url }));
});
