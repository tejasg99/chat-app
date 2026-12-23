import { Router } from "express";
import {
  getUserChats,
  getChatById,
  createDirectChat,
  createGroupChat,
  addMembers,
  prepareMembers,
  removeMember,
  updateGroupAvatarHandler,
  updateGroup,
  acceptRequest,
  declineRequest,
  getInvites,
  acceptInvite,
  declineInvite,
  addAdmin,
  removeAdmin,
  clearChat,
  deleteChat,
  setChatTimer,
  turnOnEncryption,
  getRoster,
  signRoster,
  setGroupProfile,
} from "../controllers/chat.controller.ts";
import {
  getMessages,
  sendMessage,
  sendImageMessage,
  sendSealedPhoto,
  markAsRead,
} from "../controllers/message.controller.ts";
import { getGroupPhoto } from "../controllers/photo.controller.ts";
import {
  canChangeGroupPhoto,
  canChangeGroupProfile,
  canPostInChat,
} from "../middlewares/chatAccess.middleware.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import { requireVerifiedEmail } from "../middlewares/verifiedEmail.middleware.ts";
import { uploadChatImage, uploadSealedPhoto } from "../middlewares/upload.middleware.ts";
import { checkUploadQuota, countUpload, limitUser } from "../middlewares/userLimit.middleware.ts";
import { checkIdParams } from "../utils/objectId.ts";

const router = Router();

// All chat routes are protected
router.use(protect);
checkIdParams(router, { chatId: "Chat not found", memberId: "That person isn't in this group" });

// ─── Chat Routes ──────────────────────────────────────────────────────────────
router.get("/", getUserChats);
// Before /:chatId, which would take "invites" for an id
router.get("/invites", getInvites);
router.get("/:chatId", getChatById);
// Reaching new people needs a verified email (S11). The controllers limit how many
// chats someone starts and people they add, once they know the number (S19)
router.post("/direct", requireVerifiedEmail, createDirectChat);
router.post("/group", requireVerifiedEmail, createGroupChat);
router.post("/:chatId/members", requireVerifiedEmail, addMembers);
router.post(
  "/:chatId/members/prepare",
  requireVerifiedEmail,
  limitUser("chat:manage"),
  prepareMembers,
);
router.delete("/:chatId/members/:memberId", limitUser("chat:manage"), removeMember);
router.patch("/:chatId", limitUser("chat:manage"), updateGroup);
router.post("/:chatId/accept", limitUser("chat:manage"), acceptRequest);
router.delete("/:chatId/request", limitUser("chat:manage"), declineRequest);
router.post("/:chatId/invite/accept", limitUser("chat:manage"), acceptInvite);
router.delete("/:chatId/invite", limitUser("chat:manage"), declineInvite);
router.put("/:chatId/admins/:memberId", limitUser("chat:manage"), addAdmin);
router.delete("/:chatId/admins/:memberId", limitUser("chat:manage"), removeAdmin);
router.post("/:chatId/clear", limitUser("chat:manage"), clearChat);
router.delete("/:chatId", limitUser("chat:manage"), deleteChat);
router.put("/:chatId/timer", limitUser("chat:manage"), setChatTimer);
router.post("/:chatId/encryption", limitUser("chat:manage"), turnOnEncryption);
// Encrypted groups (M16): who is in them, signed by an admin's device, and their photo
router.get("/:chatId/roster", limitUser("crypto:read"), getRoster);
router.post("/:chatId/roster", limitUser("chat:manage"), signRoster);
router.get("/:chatId/photo", getGroupPhoto);
router.put(
  "/:chatId/profile",
  canChangeGroupProfile,
  limitUser("chat:manage", "upload:image"),
  checkUploadQuota,
  uploadSealedPhoto,
  countUpload,
  setGroupProfile,
);

// Who may upload is settled before uploadChatImage reads the multipart body, so a
// stranger's file is never buffered or sent to Cloudinary (S19)
router.patch(
  "/:chatId/avatar",
  canChangeGroupPhoto,
  limitUser("chat:manage", "upload:image"),
  checkUploadQuota,
  uploadChatImage,
  countUpload,
  updateGroupAvatarHandler,
);

// ─── Message Routes (scoped under chat) ──────────────────────────────────────
router.get("/:chatId/messages", getMessages);
// These spend from the same buckets as the socket events (services/rateLimit.service.ts)
router.post("/:chatId/messages", limitUser("message:send"), sendMessage);
router.post(
  "/:chatId/messages/image",
  canPostInChat,
  limitUser("message:send", "upload:image"),
  checkUploadQuota,
  uploadChatImage,
  countUpload,
  sendImageMessage,
);
router.post(
  "/:chatId/messages/encrypted-photo",
  canPostInChat,
  limitUser("message:send", "upload:image"),
  checkUploadQuota,
  uploadSealedPhoto,
  countUpload,
  sendSealedPhoto,
);
router.patch("/:chatId/messages/read", limitUser("message:read"), markAsRead);

export default router;
