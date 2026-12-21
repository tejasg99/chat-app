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
  verifyTwoFactor,
  getTwoFactorStatus,
  startTwoFactorSetup,
  confirmTwoFactorSetup,
  turnOffTwoFactor,
  newRecoveryCodes,
  reauthenticate,
  requireRecentAuth,
} from "../controllers/auth.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import {
  loginRateLimiter,
  signupRateLimiter,
  sensitiveRateLimiter,
} from "../middlewares/rateLimiter.middleware.ts";
import { requireFeature } from "../middlewares/feature.middleware.ts";
import { checkIdParams } from "../utils/objectId.ts";

const router = Router();

checkIdParams(router, { sessionId: "Session not found" });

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

// Two-step sign-in. /2fa/verify finishes a sign-in, so it has no session yet.
router.post("/2fa/verify", loginRateLimiter, verifyTwoFactor);
router.get("/2fa", protect, getTwoFactorStatus);
router.post("/2fa/setup", protect, sensitiveRateLimiter, startTwoFactorSetup);
router.post("/2fa/enable", protect, sensitiveRateLimiter, confirmTwoFactorSetup);
router.post("/2fa/disable", protect, requireRecentAuth, turnOffTwoFactor);
router.post("/2fa/recovery-codes", protect, requireRecentAuth, newRecoveryCodes);

// Confirm it's you before a sensitive change (Google-only accounts: GET /google?intent=reauth)
router.post("/reauth", protect, sensitiveRateLimiter, reauthenticate);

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
