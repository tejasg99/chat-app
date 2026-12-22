import { Router } from "express";
import { deleteMessage, deleteMessages, editMessage } from "../controllers/message.controller.ts";
import { getPhotoUrl } from "../controllers/photo.controller.ts";
import { toggleReaction } from "../controllers/reaction.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import { limitUser } from "../middlewares/userLimit.middleware.ts";
import { checkIdParams } from "../utils/objectId.ts";

const router = Router();

router.use(protect);
checkIdParams(router, { messageId: "Message not found" });

// Standalone message operations (not scoped to a chat). They spend from the same
// buckets as the socket events (services/rateLimit.service.ts)
router.get("/:messageId/photo", getPhotoUrl);
// Before /:messageId, which would take "delete" for an id
router.post("/delete", limitUser("message:delete"), deleteMessages);
router.delete("/:messageId", limitUser("message:delete"), deleteMessage);
router.patch("/:messageId", limitUser("message:edit"), editMessage);
router.post("/:messageId/reactions", limitUser("message:react"), toggleReaction);

export default router;
