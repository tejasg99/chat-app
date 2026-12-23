import type { RequestHandler } from "express";
import {
  assertCanChangeGroupAvatar,
  assertCanChangeGroupProfile,
} from "../services/chat.service.ts";
import { requireCanSend } from "../services/message.service.ts";
import { discardBody } from "../utils/discardBody.ts";

// Access checks for the upload routes. They run after `protect` and before
// multer, so a refused file is never buffered, parsed or sent to Cloudinary
// (S19). The services check again when they write, since things can change
// while a file uploads.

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

export const canPostInChat = allowIf(requireCanSend);
export const canChangeGroupPhoto = allowIf(assertCanChangeGroupAvatar);
export const canChangeGroupProfile = allowIf(assertCanChangeGroupProfile);
