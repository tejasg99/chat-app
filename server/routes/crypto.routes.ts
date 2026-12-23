import { Router } from "express";
import * as crypto from "../controllers/crypto.controller.ts";
import { protect } from "../middlewares/auth.middleware.ts";
import { limitUser } from "../middlewares/userLimit.middleware.ts";

// Encrypted chats (M15). Bodies up to 512 KB (app.ts): a batch of backed-up keys is large
const router = Router();
router.use(protect);

const read = limitUser("crypto:read");
const write = limitUser("crypto:write");

router.post("/open", read, crypto.openCrypto);
router.post("/setup", limitUser("crypto:setup"), crypto.setupCrypto);
router.post("/recovery", limitUser("crypto:setup"), crypto.changeRecovery);
router.post("/sync", read, crypto.syncCrypto);
router.post("/keys/upload", write, crypto.uploadKeys);
router.post("/keys/query", read, crypto.queryKeys);
// Each call uses up keys of the other person's
router.post("/keys/claim", limitUser("crypto:claim"), crypto.claimKeys);
router.post("/keys/signatures", write, crypto.uploadSignatures);
router.post("/to-device", write, crypto.sendToDevice);
router.put("/backup", write, crypto.putBackup);
router.get("/backup", read, crypto.getBackup);
router.put("/spare", write, crypto.putSpare);
router.get("/spare", read, crypto.getSpare);
router.get("/spare/events", read, crypto.spareEvents);
router.delete("/device", write, crypto.removeDevice);

export default router;
