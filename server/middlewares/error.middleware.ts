import { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import multer from "multer";
import { ApiError } from "../utils/ApiError.ts";
import { createApiResponse } from "../utils/ApiResponse.ts";
import { logger } from "../utils/logger.ts";
import { env } from "../config/env.ts";
import { reportError } from "../utils/errorReporter.ts";

export const errorHandler = (
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  // Zod validation errors
  if (err instanceof ZodError) {
    const errors = err.issues.map((e) => `${e.path.join(".")}: ${e.message}`);
    res.status(422).json(createApiResponse(422, "Validation failed", { errors }));
    return;
  }

  // Known operational errors
  if (err instanceof ApiError) {
    res
      .status(err.statusCode)
      .json(
        createApiResponse(
          err.statusCode,
          err.message,
          err.errors.length ? { errors: err.errors } : null,
        ),
      );
    return;
  }

  // Mongoose duplicate key
  if (
    (err as NodeJS.ErrnoException).name === "MongoServerError" &&
    (err as NodeJS.ErrnoException & { code?: number }).code === 11000
  ) {
    res.status(409).json(createApiResponse(409, "Resource already exists"));
    return;
  }

  // Upload limits (file too big, too many files, unexpected field)
  if (err instanceof multer.MulterError) {
    const tooBig = err.code === "LIMIT_FILE_SIZE";
    res
      .status(tooBig ? 413 : 400)
      .json(
        createApiResponse(
          tooBig ? 413 : 400,
          tooBig ? "Image must be 5 MB or smaller" : err.message,
        ),
      );
    return;
  }

  // Malformed JSON body or a body over the size limit (from express.json)
  const status = (err as { status?: number; type?: string }).status;
  if (status === 400 || status === 413) {
    res
      .status(status)
      .json(
        createApiResponse(
          status,
          status === 413 ? "Request body too large" : "Malformed request body",
        ),
      );
    return;
  }

  // Unknown errors
  (req.log ?? logger).error({ err }, "Unhandled error");
  reportError(err, { reqId: req.id, method: req.method, path: req.originalUrl.split("?")[0] });
  res
    .status(500)
    .json(
      createApiResponse(500, env.nodeEnv === "production" ? "Internal server error" : err.message),
    );
};

export const notFoundHandler = (_req: Request, res: Response): void => {
  res.status(404).json(createApiResponse(404, "Route not found"));
};
