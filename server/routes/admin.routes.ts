import { Router } from "express";
import { banUser, unbanUser } from "../controllers/user.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import { requireAdmin } from "../middlewares/admin.middleware.ts";

// Moderation. Report listing and status changes live under /api/reports.
const router = Router();

router.use(protect, requireAdmin);

router.post("/users/:userId/ban", banUser);
router.delete("/users/:userId/ban", unbanUser);

export default router;
