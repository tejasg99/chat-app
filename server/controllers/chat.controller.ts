import { Request, Response } from "express";
import {
  getOrCreateDirectChatService,
  createGroupChatService,
  getUserChatsService,
  getChatByIdService,
  addMembersService,
  removeMemberService,
  updateGroupAvatarService,
  updateGroupService,
  setAdminService,
  clearChatService,
  setChatTimerService,
  turnOnEncryptionService,
  getRosterService,
  prepareMembersService,
  requireReadyForGroups,
  setGroupProfileService,
  signRosterService,
} from "../services/chat.service.ts";
import {
  acceptInviteService,
  declineInviteService,
  getInvitesService,
} from "../services/invite.service.ts";
import { acceptRequestService, declineRequestService } from "../services/request.service.ts";
import {
  addMembersSchema,
  chatListQuerySchema,
  createDirectChatSchema,
  createGroupChatSchema,
  updateGroupSchema,
  chatTimerSchema,
} from "../validations/chat.validation.ts";
import {
  groupProfileSchema,
  rosterQuerySchema,
  signedRosterSchema,
  type SignedRoster,
} from "../validations/roster.validation.ts";
import { env } from "../config/env.ts";
import { queuePhotoDeletion } from "../services/photoDeletion.service.ts";
import { enforceLimit } from "../middlewares/userLimit.middleware.ts";
import { uploadImageService, uploadSealedPhotoService } from "../services/upload.service.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { ApiError } from "../utils/ApiError.ts";

/**
 * The signed member list that has to come with a change in an encrypted group (M16).
 * Whether one is needed is up to the service: this only reads it.
 */
const rosterIn = (req: Request): SignedRoster | undefined => {
  const roster: unknown = (req.body as { roster?: unknown } | undefined)?.roster;
  return roster === undefined ? undefined : signedRosterSchema.parse(roster);
};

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

  // Said before anything is spent: the app then makes a group that isn't encrypted
  if (parsed.data.encrypted) {
    if (!env.encryptNewGroups) {
      throw new ApiError(409, "New groups don't start encrypted here", ["not_ready"]);
    }
    await requireReadyForGroups([req.user!._id.toString(), ...parsed.data.members]);
  }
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
    rosterIn(req),
  );
  res.status(200).json(createApiResponse(200, "Members added", chat));
});

// ─── POST /api/chats/:chatId/members/prepare — Before adding to an encrypted group ─
export const prepareMembers = asyncHandler(async (req: Request, res: Response) => {
  const { members } = addMembersSchema.parse(req.body);
  await prepareMembersService(req.params.chatId as string, req.user!._id.toString(), members);
  res.status(200).json(createApiResponse(200, "Ready to add"));
});

// ─── DELETE /api/chats/:chatId/members/:memberId — Remove a member / leave ────
// data is null when you left yourself, or the last member did and the group closed
export const removeMember = asyncHandler(async (req: Request, res: Response) => {
  const chat = await removeMemberService(
    req.params.chatId as string,
    req.user!._id.toString(),
    req.params.memberId as string,
    rosterIn(req),
  );
  res.status(200).json(createApiResponse(200, "Member removed", chat));
});

// ─── PATCH /api/chats/:chatId — Name and settings of a group (admins) ────────
export const updateGroup = asyncHandler(async (req: Request, res: Response) => {
  const parsed = updateGroupSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;

  const chat = await updateGroupService(
    req.params.chatId as string,
    req.user!._id.toString(),
    parsed.data,
  );
  res.status(200).json(createApiResponse(200, "Group updated", chat));
});

// ─── Message requests (S27) ───────────────────────────────────────────────────
// POST   /api/chats/:chatId/accept   — The person it was for says yes
// DELETE /api/chats/:chatId/request  — ...or deletes it. The sender isn't told.
export const acceptRequest = asyncHandler(async (req: Request, res: Response) => {
  const chat = await acceptRequestService(req.params.chatId as string, req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Request accepted", chat));
});

export const declineRequest = asyncHandler(async (req: Request, res: Response) => {
  await declineRequestService(req.params.chatId as string, req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Request deleted"));
});

// ─── Group invites (S27) ──────────────────────────────────────────────────────
// GET    /api/chats/invites                — Groups you're invited to
// POST   /api/chats/:chatId/invite/accept  — Join
// DELETE /api/chats/:chatId/invite         — Turn it down
export const getInvites = asyncHandler(async (req: Request, res: Response) => {
  const invites = await getInvitesService(req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Invites fetched", invites));
});

export const acceptInvite = asyncHandler(async (req: Request, res: Response) => {
  const chat = await acceptInviteService(req.params.chatId as string, req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Joined the group", chat));
});

export const declineInvite = asyncHandler(async (req: Request, res: Response) => {
  await declineInviteService(req.params.chatId as string, req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Invite declined"));
});

// ─── PUT / DELETE /api/chats/:chatId/admins/:memberId — Promote / demote ─────
const setAdmin = (makeAdmin: boolean) =>
  asyncHandler(async (req: Request, res: Response) => {
    const chat = await setAdminService(
      req.params.chatId as string,
      req.user!._id.toString(),
      req.params.memberId as string,
      makeAdmin,
      rosterIn(req),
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

// ─── Clear and delete chat, for yourself (M14) ────────────────────────────────
// POST   /api/chats/:chatId/clear  — Nothing sent so far is shown to you again
// DELETE /api/chats/:chatId        — The same, and it leaves your list until the next message
export const clearChat = asyncHandler(async (req: Request, res: Response) => {
  const result = await clearChatService(req.params.chatId as string, req.user!._id.toString());
  res.status(200).json(createApiResponse(200, "Chat cleared", result));
});

export const deleteChat = asyncHandler(async (req: Request, res: Response) => {
  const result = await clearChatService(req.params.chatId as string, req.user!._id.toString(), {
    hide: true,
  });
  res.status(200).json(createApiResponse(200, "Chat deleted", result));
});

// ─── PUT /api/chats/:chatId/timer — Disappearing messages (M14) ───────────────
export const setChatTimer = asyncHandler(async (req: Request, res: Response) => {
  const parsed = chatTimerSchema.safeParse(req.body);
  if (!parsed.success) throw parsed.error;
  const chat = await setChatTimerService(
    req.params.chatId as string,
    req.user!._id.toString(),
    parsed.data.seconds,
  );
  res.status(200).json(createApiResponse(200, "Timer changed", chat));
});

// ─── POST /api/chats/:chatId/encryption — Encrypt this chat, for good (M15) ──
// A group's first signed member list and its encrypted name come with it (M16)
export const turnOnEncryption = asyncHandler(async (req: Request, res: Response) => {
  const chat = await turnOnEncryptionService(
    req.params.chatId as string,
    req.user!._id.toString(),
    rosterIn(req),
  );
  res.status(200).json(createApiResponse(200, "Encryption is on", chat));
});

// ─── Encrypted groups (M16) ───────────────────────────────────────────────────
// GET  /api/chats/:chatId/roster?since=  — The current signed member list, or all since one
// POST /api/chats/:chatId/roster         — A new one (admins)
// PUT  /api/chats/:chatId/profile        — Another name or photo, encrypted (admins)
export const getRoster = asyncHandler(async (req: Request, res: Response) => {
  const { since } = rosterQuerySchema.parse(req.query);
  const lists = await getRosterService(
    req.params.chatId as string,
    req.user!._id.toString(),
    since,
  );
  res.set("Cache-Control", "private, no-store");
  res.status(200).json(createApiResponse(200, "Member list", lists));
});

export const signRoster = asyncHandler(async (req: Request, res: Response) => {
  const chat = await signRosterService(
    req.params.chatId as string,
    req.user!._id.toString(),
    signedRosterSchema.parse(req.body),
  );
  res.status(200).json(createApiResponse(200, "Member list signed", chat));
});

export const setGroupProfile = asyncHandler(async (req: Request, res: Response) => {
  const { change, photo, ...roster } = groupProfileSchema.parse(req.body ?? {});
  if ((photo === "new") !== !!req.file) throw new ApiError(400, "No file provided");

  const stored = req.file ? await uploadSealedPhotoService(req.file.buffer) : undefined;
  try {
    const chat = await setGroupProfileService(
      req.params.chatId as string,
      req.user!._id.toString(),
      roster,
      change,
      photo === "none" ? null : stored,
    );
    res.status(200).json(createApiResponse(200, "Group updated", chat));
  } catch (err) {
    await queuePhotoDeletion(stored);
    throw err;
  }
});
