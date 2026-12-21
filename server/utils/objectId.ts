import type { Router } from "express";
import { z } from "zod";
import { ApiError } from "./ApiError.ts";

/*
 * The one check for database ids (S30). Mongoose's own ObjectId.isValid also takes
 * any 12-character string, and an id that slips past it makes the query throw,
 * which used to reach clients as a 500.
 */
const OBJECT_ID = /^[a-f0-9]{24}$/i;

export const isObjectId = (value: unknown): value is string =>
  typeof value === "string" && OBJECT_ID.test(value);

/** For ids in bodies, query strings and socket payloads: a bad one is a 422 */
export const objectIdSchema = z.string({ error: "Invalid id" }).regex(OBJECT_ID, "Invalid id");

/**
 * Checks ids in a router's paths before any handler runs. One that can't exist
 * gets the same 404 as one that doesn't: `{ chatId: "Chat not found" }`.
 */
export const checkIdParams = (router: Router, notFound: Record<string, string>): void => {
  for (const [name, message] of Object.entries(notFound)) {
    router.param(name, (_req, _res, next, value) => {
      next(isObjectId(value) ? undefined : new ApiError(404, message));
    });
  }
};
