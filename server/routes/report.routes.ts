import { Router } from "express";
import {
  submitReport,
  getAllReports,
  updateReportStatus,
  getMyReports,
} from "../controllers/report.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import { requireAdmin } from "../middlewares/admin.middleware.ts";

const router = Router();

router.use(protect);

router.post("/", submitReport);
router.get("/", requireAdmin, getAllReports);
router.get("/mine", getMyReports);
router.patch("/:reportId", requireAdmin, updateReportStatus);

export default router;
