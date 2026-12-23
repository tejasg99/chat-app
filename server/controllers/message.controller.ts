import { Request, Response } from "express";
import {
  sendMessageService,
  getMessagesService,
  deleteMessageService,
  markAsReadService,
  editMessageService,
  deleteMessagesService,
} from "../services/message.service.ts";
import { uploadPhotoService, uploadSealedPhotoService } from "../services/upload.service.ts";
import { queuePhotoDeletion } from "../services/photoDeletion.service.ts";
import {
  sendMessageSchema,
  messagePaginationSchema,
  clientIdSchema,
  imageMessageSchema,
  sealedPhotoSchema,
  editMessageSchema,
  deleteQuerySchema,
  bulkDeleteSchema,
} from "../validations/chat.validation.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { ApiError } from "../utils/ApiError.ts";
import type { MessageDTO } from "../types/index.ts";

// Live delivery (message:new, message:deleted, chat:read) happens in the
// services, so REST and socket paths behave the same.

// ─── GET /api/chats/:chatId/messages ─────────────────────────────────────────
// Query params:
//   cursor  — _id of the oldest message the client has (omit for first load)
//   limit   — number of messages to fetch (default 30, max 50)
//
// Usage flow:
//   1. Open chat  → GET /messages              (no cursor)
//   2. Scroll up  → GET /messages?cursor=<id>  (cursor from previous response)
//   3. New msgs   → delivered via Socket.io, no polling needed
export const getMessages = asyncHandler(async (req: Request, res: Response) => {
  const parsed = messagePaginationSchema.safeParse(req.query);
  if (!parsed.success) throw parsed.error;

  const result = await getMessagesService({
    chatId: req.params.chatId as string,
    userId: req.user!._id.toString(),
    cursor: parsed.data.cursor,
    limit: parsed.data.limit,
  });

  res.status(200).json(createApiResponse(200, "Messages fetched", result));
});

// ─── POST /api/chats/:chatId/messages — Send a message via REST ───────────────
// Note: Real-time sending is done via Socket.io; this is a REST fallback
export const sendMessage = asyncHandler(async (req: Request, res: Response) => {
  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const dto = await sendMessageService({
    chatId: req.params.chatId as string,
    senderId: req.user!._id.toString(),
    content: parsed.data.content ?? "",
    encrypted: parsed.data.encrypted,
    epoch: parsed.data.epoch,
    type: "text",
    replyTo: parsed.data.replyTo,
    clientId: parsed.data.clientId,
  });

  res.status(201).json(createApiResponse(201, "Message sent", dto));
});

// ─── POST /api/chats/:chatId/messages/image ───────────────────────────────────
// Flow:
//   1. Multer parses the multipart body → file lands in req.file.buffer
//   2. Upload buffer to Cloudinary as a private file
//   3. Save a message with type: "image" and where the file is kept
//   4. Send each member the message with their own link to the photo (S18)
export const sendImageMessage = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw new ApiError(400, "No image file provided");

  // Checked before anything is stored
  const parsed = imageMessageSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw parsed.error;

  // Upload to Cloudinary first
  const image = await uploadPhotoService(req.file.buffer);

  const clientId = clientIdSchema.safeParse(req.body?.clientId).data;
  let dto: MessageDTO;
  try {
    dto = await sendMessageService({
      chatId: req.params.chatId as string,
      senderId: req.user!._id.toString(),
      content: "Photo",
      type: "image",
      replyTo: parsed.data.replyTo,
      clientId,
      image,
    });
  } catch (err) {
    await queuePhotoDeletion(image);
    throw err;
  }

  res.status(201).json(createApiResponse(201, "Image message sent", dto));
});

// ─── POST /api/chats/:chatId/messages/encrypted-photo ─────────────────────────
// The browser encrypted the photo; what opens it is inside the encrypted message. The
// file is stored as it is, since there's no picture here to resize or check (M15).
export const sendSealedPhoto = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw new ApiError(400, "No file provided");
  const parsed = sealedPhotoSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw parsed.error;
  const { clientId, replyTo, ciphertext, commitment, epoch } = parsed.data;

  const image = await uploadSealedPhotoService(req.file.buffer);
  let dto: MessageDTO;
  try {
    dto = await sendMessageService({
      chatId: req.params.chatId as string,
      senderId: req.user!._id.toString(),
      content: "",
      encrypted: { ciphertext, commitment },
      epoch,
      replyTo,
      clientId,
      image,
    });
  } catch (err) {
    await queuePhotoDeletion(image);
    throw err;
  }
  res.status(201).json(createApiResponse(201, "Photo sent", dto));
});

// ─── DELETE /api/messages/:messageId?scope=me|everyone ───────────────────────
// "everyone" (the default) answers with the tombstone, "me" with nothing.
export const deleteMessage = asyncHandler(async (req: Request, res: Response) => {
  const parsed = deleteQuerySchema.safeParse(req.query);
  if (!parsed.success) throw parsed.error;
  const message = await deleteMessageService(
    req.params.messageId as string,
    req.user!._id.toString(),
    parsed.data.scope,
  );
  res.status(200).json(createApiResponse(200, "Message deleted", message));
});

// ─── POST /api/messages/delete — Several messages of one chat ────────────────
export const deleteMessages = asyncHandler(async (req: Request, res: Response) => {
  const parsed = bulkDeleteSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;
  const result = await deleteMessagesService(
    req.user!._id.toString(),
    parsed.data.messageIds,
    parsed.data.scope,
  );
  res.status(200).json(createApiResponse(200, "Messages deleted", result));
});

// ─── PATCH /api/messages/:messageId — Edit your own text message ──────────────
export const editMessage = asyncHandler(async (req: Request, res: Response) => {
  const parsed = editMessageSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const dto = await editMessageService(
    req.params.messageId as string,
    req.user!._id.toString(),
    parsed.data,
  );
  res.status(200).json(createApiResponse(200, "Message edited", dto));
});

// ─── PATCH /api/chats/:chatId/messages/read — Mark all as read ───────────────
export const markAsRead = asyncHandler(async (req: Request, res: Response) => {
  const receipt = await markAsReadService(req.params.chatId as string, req.user!._id.toString());
  res
    .status(200)
    .json(createApiResponse(200, "Messages marked as read", { lastReadAt: receipt?.at ?? null }));
});
