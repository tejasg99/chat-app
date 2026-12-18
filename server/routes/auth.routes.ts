import { Router } from "express";
import {
  signup,
  login,
  refreshToken,
  logout,
  logoutAll,
  getSessions,
  deleteSession,
  changePassword,
  googleStart,
  verifyGoogleState,
  authenticateGoogle,
  googleCallback,
  googleExchange,
  verifyEmail,
  resendVerification,
  forgotPassword,
  resetPassword,
} from "../controllers/auth.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import {
  loginRateLimiter,
  signupRateLimiter,
  sensitiveRateLimiter,
} from "../middlewares/rateLimiter.middleware.ts";
import { requireFeature } from "../middlewares/feature.middleware.ts";

const router = Router();

router.post("/signup", signupRateLimiter, signup);
router.post("/login", loginRateLimiter, login);
router.post("/refresh-token", refreshToken);
router.post("/logout", logout);
router.post("/logout-all", protect, logoutAll);
router.post("/change-password", protect, sensitiveRateLimiter, changePassword);

router.post("/verify-email", sensitiveRateLimiter, verifyEmail);
router.post("/verify-email/resend", protect, sensitiveRateLimiter, resendVerification);
router.post("/forgot-password", sensitiveRateLimiter, forgotPassword);
router.post("/reset-password", sensitiveRateLimiter, resetPassword);

router.get("/sessions", protect, getSessions);
router.delete("/sessions/:sessionId", protect, deleteSession);

// Google OAuth. ?platform=mobile ends in a deep link carrying a one-time code.
router.get("/google", requireFeature("googleAuth"), googleStart);
router.get(
  "/google/callback",
  requireFeature("googleAuth"),
  verifyGoogleState,
  authenticateGoogle,
  googleCallback,
);
router.post("/google/exchange", sensitiveRateLimiter, googleExchange);

export default router;
