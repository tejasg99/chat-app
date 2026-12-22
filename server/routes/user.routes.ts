import { Router } from "express";
import {
  getProfile,
  updateProfile,
  updatePrivacy,
  uploadAvatar,
  blockUserHandler,
  unblockUserHandler,
  searchUsers,
  getUserProfile,
  getBlockedUsers,
  deleteAccount,
  exportMyData,
} from "../controllers/user.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import { requireVerifiedEmail } from "../middlewares/verifiedEmail.middleware.ts";
import { sensitiveRateLimiter } from "../middlewares/rateLimiter.middleware.ts";
import { uploadAvatar as uploadAvatarMiddleware } from "../middlewares/upload.middleware.ts";
import { checkUploadQuota, countUpload, limitUser } from "../middlewares/userLimit.middleware.ts";
import { checkIdParams } from "../utils/objectId.ts";

const router = Router();

// All user routes require authentication
router.use(protect);
checkIdParams(router, { userId: "User not found", targetId: "User not found" });

router.get("/me", getProfile);
router.patch("/me", updateProfile);
router.patch("/me/privacy", limitUser("user:privacy"), updatePrivacy);
router.delete("/me", sensitiveRateLimiter, deleteAccount);
router.get("/me/blocked", getBlockedUsers);
router.get("/me/export", sensitiveRateLimiter, exportMyData);
// Limits first, so a refused file is never read; the quota counts what was read
router.post(
  "/me/avatar",
  limitUser("upload:image"),
  checkUploadQuota,
  uploadAvatarMiddleware,
  countUpload,
  uploadAvatar,
);

// Search must come before /:userId to avoid route shadowing
router.get("/search", requireVerifiedEmail, limitUser("user:search"), searchUsers);

router.get("/:userId", getUserProfile);

router.post("/block/:targetId", limitUser("user:block"), blockUserHandler);
router.delete("/block/:targetId", limitUser("user:block"), unblockUserHandler);

export default router;
