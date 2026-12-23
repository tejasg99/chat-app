import { Router } from "express";
import authRoutes from "./auth.routes.ts";
import userRoutes from "./user.routes.ts";
import chatRoutes from "./chat.routes.ts";
import messageRoutes from "./message.routes.ts";
import reportRoutes from "./report.routes.ts";
import adminRoutes from "./admin.routes.ts";
import cryptoRoutes from "./crypto.routes.ts";
import { getPhoto } from "../controllers/photo.controller.ts";
import { env } from "../config/env.ts";
import { requireAllowedOrigin } from "../middlewares/origin.middleware.ts";
import { readFromMemory } from "../services/memoryUpload.service.ts";
import { lastMailTo } from "../services/mail.service.ts";

const router = Router();

// Auth writes must come from one of our origins, or from a client with none (S29)
router.use("/auth", requireAllowedOrigin, authRoutes);
router.use("/users", userRoutes);
router.use("/chats", chatRoutes);
router.use("/messages", messageRoutes);
router.use("/reports", reportRoutes);
router.use("/admin", adminRoutes);
router.use("/crypto", cryptoRoutes);
// Message photos. Not behind `protect`: the signed link is the check (S18)
router.get("/photos/:messageId", getPhoto);

// UPLOAD_DRIVER=memory only (never in production, see config/env.ts)
if (env.uploadDriver === "memory") {
  router.get("/uploads/memory/:id", (req, res) => {
    const image = readFromMemory(req.params.id);
    if (!image) {
      res.status(404).end();
      return;
    }
    // One of four image types, from the file's bytes (never from what the uploader said)
    res
      .set({ "Content-Type": image.mime, "Cache-Control": "private, max-age=3600" })
      .send(image.bytes);
  });
}

// E2E only: the newest email the console driver "sent" to an address, so a journey
// can follow a verification or reset link. Never mounted outside NODE_ENV=test.
if (env.nodeEnv === "test" && env.mailDriver === "console") {
  router.get("/test/mail", (req, res) => {
    const subject = String(req.query.subject ?? "").toLowerCase();
    const mail = lastMailTo(String(req.query.to ?? ""), subject);
    if (!mail) {
      res.status(404).end();
      return;
    }
    res.json({ subject: mail.subject, text: mail.text });
  });
}

export default router;
