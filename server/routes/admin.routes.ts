import { Router } from "express";
import { banUser, unbanUser } from "../controllers/user.controller.ts";
import {
  getModerationLog,
  listUserChats,
  readChat,
  revealReporter,
} from "../controllers/admin.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import { requireAdmin } from "../middlewares/admin.middleware.ts";
import { checkIdParams } from "../utils/objectId.ts";

// Moderation (admins with two-step only). Report listing and status changes live under /api/reports.
const router = Router();

router.use(protect, requireAdmin);
checkIdParams(router, {
  userId: "User not found",
  reportId: "Report not found",
  chatId: "Chat not found",
});

router.post("/users/:userId/ban", banUser);
router.delete("/users/:userId/ban", unbanUser);

// Append-only history of the above and of report changes (S33)
router.get("/log", getModerationLog);
router.post("/reports/:reportId/reporter", revealReporter);

// Reading chats, reported or not. Each look is logged with its reason.
router.post("/users/:userId/chats", listUserChats);
router.post("/chats/:chatId/messages", readChat);

export default router;
