import { Request, Response } from "express";
import {
  getOrCreateDirectChatService,
  createGroupChatService,
  getUserChatsService,
  getChatByIdService,
  addMembersService,
  removeMemberService,
  updateGroupAvatarService,
  renameGroupService,
  setAdminService,
} from "../services/chat.service.ts";
import {
  addMembersSchema,
  chatListQuerySchema,
  createDirectChatSchema,
  createGroupChatSchema,
  renameGroupSchema,
} from "../validations/chat.validation.ts";
import { enforceLimit } from "../middlewares/userLimit.middleware.ts";
import { uploadImageService } from "../services/upload.service.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { ApiError } from "../utils/ApiError.ts";

// ─── GET /api/chats — Get all chats for logged-in user ───────────────────────
// Optional paging: ?limit=50&before=<updatedAt of the last chat you have>
export const getUserChats = asyncHandler(async (req: Request, res: Response) => {
  const parsed = chatListQuerySchema.safeParse(req.query);
  if (!parsed.success) throw parsed.error;
  const chats = await getUserChatsService(req.user!._id.toString(), parsed.data);
  res.status(200).json(createApiResponse(200, "Chats fetched", chats));
});

// ─── GET /api/chats/:chatId — Get a single chat ───────────────────────────────
export const getChatById = asyncHandler(async (req: Request, res: Response) => {
  const chat = await getChatByIdService(req.params.chatId as string, req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Chat fetched", chat));
});

// ─── POST /api/chats/direct — Create or get a direct chat ────────────────────
export const createDirectChat = asyncHandler(async (req: Request, res: Response) => {
  const parsed = createDirectChatSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const { chat, isNew } = await getOrCreateDirectChatService({
    currentUserId: req.user!._id.toString(),
    targetUserId: parsed.data.targetUserId,
    // Opening a chat you already have is free
    beforeCreate: () => enforceLimit(req, res, "chat:direct"),
  });

  res
    .status(isNew ? 201 : 200)
    .json(
      createApiResponse(isNew ? 201 : 200, isNew ? "Chat created" : "Chat already exists", chat),
    );
});

// ─── POST /api/chats/group — Create a group chat ─────────────────────────────
export const createGroupChat = asyncHandler(async (req: Request, res: Response) => {
  const parsed = createGroupChatSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  await enforceLimit(req, res, "chat:group");
  await enforceLimit(req, res, "chat:invite", parsed.data.members.length);

  const chat = await createGroupChatService({
    ...parsed.data,
    createdBy: req.user!._id.toString(),
  });

  res.status(201).json(createApiResponse(201, "Group chat created", chat));
});

// ─── POST /api/chats/:chatId/members — Add members ───────────────────────────
export const addMembers = asyncHandler(async (req: Request, res: Response) => {
  const parsed = addMembersSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  await enforceLimit(req, res, "chat:invite", parsed.data.members.length);

  const chat = await addMembersService(
    req.params.chatId as string,
    req.user!._id.toString(),
    parsed.data.members,
  );
  res.status(200).json(createApiResponse(200, "Members added", chat));
});

// ─── DELETE /api/chats/:chatId/members/:memberId — Remove a member / leave ────
// data is null when the last member left and the group closed
export const removeMember = asyncHandler(async (req: Request, res: Response) => {
  const chat = await removeMemberService(
    req.params.chatId as string,
    req.user!._id.toString(),
    req.params.memberId as string,
  );
  res.status(200).json(createApiResponse(200, "Member removed", chat));
});

// ─── PATCH /api/chats/:chatId — Rename a group (admins) ──────────────────────
export const updateGroup = asyncHandler(async (req: Request, res: Response) => {
  const parsed = renameGroupSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const chat = await renameGroupService(
    req.params.chatId as string,
    req.user!._id.toString(),
    parsed.data.name,
  );
  res.status(200).json(createApiResponse(200, "Group updated", chat));
});

// ─── PUT / DELETE /api/chats/:chatId/admins/:memberId — Promote / demote ─────
const setAdmin = (makeAdmin: boolean) =>
  asyncHandler(async (req: Request, res: Response) => {
    const chat = await setAdminService(
      req.params.chatId as string,
      req.user!._id.toString(),
      req.params.memberId as string,
      makeAdmin,
    );
    res.status(200).json(createApiResponse(200, makeAdmin ? "Admin added" : "Admin removed", chat));
  });

export const addAdmin = setAdmin(true);
export const removeAdmin = setAdmin(false);

// ─── PATCH /api/chats/:chatId/avatar ─────────────────────────────────────────
// Accepts a multipart/form-data request with field name "image"
// Uploads to Cloudinary then updates the chat document
// Admin only — guard enforced in service layer
export const updateGroupAvatarHandler = asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw new ApiError(400, "No image file provided");

  // Reuse the general image upload service with a dedicated folder
  const uploadResult = await uploadImageService(req.file.buffer, "chat-app/group-avatars");

  const chat = await updateGroupAvatarService(
    req.params.chatId as string,
    req.user!._id.toString(),
    uploadResult,
  );

  res.status(200).json(
    createApiResponse(200, "Group avatar updated", {
      avatar: chat.avatar,
      chat,
    }),
  );
});
