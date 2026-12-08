import { Router } from "express";
import { deleteMessage, editMessage } from "../controllers/message.controller.ts";
import { toggleReaction } from "../controllers/reaction.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";

const router = Router();

router.use(protect);

// Standalone message operations (not scoped to a chat)
router.delete("/:messageId", deleteMessage);
router.patch("/:messageId", editMessage);
router.post("/:messageId/reactions", toggleReaction);

export default router;
