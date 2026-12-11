import { Router } from "express";
import authRoutes from "./auth.routes.ts";
import userRoutes from "./user.routes.ts";
import chatRoutes from "./chat.routes.ts";
import messageRoutes from "./message.routes.ts";
import reportRoutes from "./report.routes.ts";
import adminRoutes from "./admin.routes.ts";
import { env } from "../config/env.ts";
import { readFromMemory } from "../services/memoryUpload.service.ts";

const router = Router();

router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/chats", chatRoutes);
router.use("/messages", messageRoutes);
router.use("/reports", reportRoutes);
router.use("/admin", adminRoutes);

// UPLOAD_DRIVER=memory only (never in production, see config/env.ts)
if (env.uploadDriver === "memory") {
  router.get("/uploads/memory/:id", (req, res) => {
    const image = readFromMemory(req.params.id);
    if (!image) {
      res.status(404).end();
      return;
    }
    res.type(image.mime).set("Cache-Control", "private, max-age=3600").send(image.bytes);
  });
}

export default router;
