import type { Request, RequestHandler } from "express";
import { assertCanChangeGroupAvatar } from "../services/chat.service.ts";
import { requireCanPost } from "../services/message.service.ts";

// Access checks for the upload routes. They run after `protect` and before
// multer, so a refused file is never buffered, parsed or sent to Cloudinary
// (S19). The services check again when they write, since things can change
// while a file uploads.

/** A little over the largest image the upload routes take (5 MB) */
const MAX_DISCARD_BYTES = 6 * 1024 * 1024;

/**
 * Throws the rest of the body away as it arrives. Answering while the client is
 * still sending resets the connection, and it would see a network error
 * instead of why it was refused. Past the limit it's answered anyway.
 */
const discardBody = (req: Request): Promise<void> =>
  new Promise((resolve) => {
    if (req.complete || req.destroyed) return resolve();
    let seen = 0;
    req.on("data", (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > MAX_DISCARD_BYTES) resolve();
    });
    req.once("end", resolve).once("close", resolve).once("error", resolve);
  });

const allowIf =
  (check: (chatId: string, userId: string) => Promise<unknown>): RequestHandler =>
  async (req, _res, next) => {
    try {
      await check(req.params.chatId as string, req.user!._id.toString());
    } catch (err) {
      await discardBody(req);
      return next(err);
    }
    next();
  };

export const canPostInChat = allowIf(requireCanPost);
export const canChangeGroupPhoto = allowIf(assertCanChangeGroupAvatar);
