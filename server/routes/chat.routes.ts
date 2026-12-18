import { Router } from "express";
import {
  getUserChats,
  getChatById,
  createDirectChat,
  createGroupChat,
  addMembers,
  removeMember,
  updateGroupAvatarHandler,
  updateGroup,
  addAdmin,
  removeAdmin,
} from "../controllers/chat.controller.ts";
import {
  getMessages,
  sendMessage,
  sendImageMessage,
  markAsRead,
} from "../controllers/message.controller.ts";
import { canChangeGroupPhoto, canPostInChat } from "../middlewares/chatAccess.middleware.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import { requireVerifiedEmail } from "../middlewares/verifiedEmail.middleware.ts";
import { uploadChatImage } from "../middlewares/upload.middleware.ts";

const router = Router();

// All chat routes are protected
router.use(protect);

// ─── Chat Routes ──────────────────────────────────────────────────────────────
router.get("/", getUserChats);
router.get("/:chatId", getChatById);
// Reaching new people needs a verified email (S11)
router.post("/direct", requireVerifiedEmail, createDirectChat);
router.post("/group", requireVerifiedEmail, createGroupChat);
router.post("/:chatId/members", requireVerifiedEmail, addMembers);
router.delete("/:chatId/members/:memberId", removeMember);
router.patch("/:chatId", updateGroup);
router.put("/:chatId/admins/:memberId", addAdmin);
router.delete("/:chatId/admins/:memberId", removeAdmin);

// Who may upload is settled before uploadChatImage reads the multipart body, so a
// stranger's file is never buffered or sent to Cloudinary (S19)
router.patch("/:chatId/avatar", canChangeGroupPhoto, uploadChatImage, updateGroupAvatarHandler);

// ─── Message Routes (scoped under chat) ──────────────────────────────────────
router.get("/:chatId/messages", getMessages);
router.post("/:chatId/messages", sendMessage);
router.post("/:chatId/messages/image", canPostInChat, uploadChatImage, sendImageMessage);
router.patch("/:chatId/messages/read", markAsRead);

export default router;
