import { Router } from "express";
import {
  submitReport,
  getAllReports,
  updateReportStatus,
  getMyReports,
} from "../controllers/report.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import { requireAdmin } from "../middlewares/admin.middleware.ts";
import { limitUser } from "../middlewares/userLimit.middleware.ts";
import { checkIdParams } from "../utils/objectId.ts";

const router = Router();

router.use(protect);
checkIdParams(router, { reportId: "Report not found" });

router.post("/", limitUser("report:create"), submitReport);
router.get("/", requireAdmin, getAllReports);
router.get("/mine", getMyReports);
router.patch("/:reportId", requireAdmin, updateReportStatus);

export default router;
