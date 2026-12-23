import type { Request, Response } from "express";
import type { z } from "zod";
import * as crypto from "../services/crypto.service.ts";
import * as schemas from "../validations/crypto.validation.ts";
import { asyncHandler } from "../utils/asyncHandler.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { ApiError } from "../utils/ApiError.ts";

// Encrypted chats (M15): public keys and ciphertext in and out. See services/crypto.service.ts

interface Who {
  userId: string;
  sessionId: string;
}

/** Validates the body (or the query, for reads), runs the service and answers with its result. */
const handle = <S extends z.ZodType>(
  schema: S,
  run: (who: Who, input: z.infer<S>) => Promise<unknown>,
) =>
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = schema.safeParse(req.method === "GET" ? req.query : (req.body ?? {}));
    if (!parsed.success) throw parsed.error;
    if (!req.sessionId) throw new ApiError(401, "Sign in again");
    const who = { userId: req.user!._id.toString(), sessionId: req.sessionId };
    res.set("Cache-Control", "private, no-store");
    res.status(200).json(createApiResponse(200, "OK", (await run(who, parsed.data)) ?? null));
  });

export const openCrypto = handle(schemas.openCryptoSchema, ({ userId, sessionId }, b) =>
  crypto.openCryptoService(userId, sessionId, b.deviceId),
);
export const setupCrypto = handle(schemas.setupCryptoSchema, ({ userId, sessionId }, b) =>
  crypto.setupCryptoService(userId, sessionId, b),
);
export const changeRecovery = handle(schemas.changeRecoverySchema, ({ userId, sessionId }, b) =>
  crypto.changeRecoveryService(userId, sessionId, b),
);
export const uploadKeys = handle(schemas.uploadKeysSchema, ({ userId, sessionId }, b) =>
  crypto.uploadKeysService(userId, sessionId, b.deviceId, b.keys),
);
export const queryKeys = handle(schemas.queryKeysSchema, ({ userId }, b) =>
  crypto.queryKeysService(userId, b.users),
);
export const claimKeys = handle(schemas.claimKeysSchema, ({ userId }, b) =>
  crypto.claimKeysService(userId, b.one_time_keys),
);
export const uploadSignatures = handle(schemas.signaturesSchema, ({ userId }, b) =>
  crypto.uploadSignaturesService(userId, b),
);
export const sendToDevice = handle(schemas.toDeviceSchema, ({ userId, sessionId }, b) =>
  crypto.sendToDeviceService(userId, sessionId, b),
);
export const syncCrypto = handle(schemas.syncCryptoSchema, ({ userId, sessionId }, b) =>
  crypto.syncCryptoService(userId, sessionId, b),
);
export const putBackup = handle(schemas.backupKeysSchema, ({ userId, sessionId }, b) =>
  crypto.putBackupService(userId, sessionId, b),
);
export const getBackup = handle(schemas.readBackupSchema, ({ userId }, q) =>
  crypto.getBackupService(userId, q.version, q.cursor),
);
export const putSpare = handle(schemas.spareSchema, ({ userId, sessionId }, b) =>
  crypto.putSpareService(userId, sessionId, b),
);
export const getSpare = handle(schemas.openCryptoSchema, ({ userId }) =>
  crypto.getSpareService(userId),
);
export const spareEvents = handle(schemas.spareEventsSchema, ({ userId }, q) =>
  crypto.spareEventsService(userId, q.deviceId, q.cursor),
);
export const removeDevice = handle(schemas.openCryptoSchema, ({ userId, sessionId }) =>
  crypto.removeDeviceService(userId, sessionId),
);
