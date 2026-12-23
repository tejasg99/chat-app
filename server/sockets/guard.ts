import type { Socket } from "socket.io";
import {
  parseSocketPayload,
  type SocketEvent,
  type SocketPayload,
} from "../validations/socket.validation.ts";
import { spendFor, type LimitedAction } from "../services/rateLimit.service.ts";
import { RATE_LIMITED } from "../middlewares/userLimit.middleware.ts";
import { ApiError } from "../utils/ApiError.ts";
import { logger } from "../utils/logger.ts";
import type {
  ClientToServerEvents,
  InterServerEvents,
  ServerToClientEvents,
  SocketData,
} from "../types/index.ts";

type SocketType = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

export type GuardResult<E extends SocketEvent> =
  | { ok: true; data: SocketPayload<E> }
  | { ok: false; error: string };

/**
 * Every client event goes through here first: the rate limit is checked,
 * then the payload is validated against its schema. Only clean, typed data
 * reaches handler logic. Rejections are logged at debug level so a flood
 * doesn't flood the logs too.
 */
export const guardEvent = async <E extends SocketEvent & LimitedAction>(
  socket: SocketType,
  event: E,
  payload: unknown,
): Promise<GuardResult<E>> => {
  if ((await spendFor(event, socket.data.userId)) > 0) {
    logger.debug({ event, userId: socket.data.userId }, "socket event rate limited");
    return { ok: false, error: RATE_LIMITED };
  }
  const parsed = parseSocketPayload(event, payload);
  if (!parsed.ok) {
    logger.debug({ event, userId: socket.data.userId, error: parsed.error }, "bad socket payload");
  }
  return parsed;
};

/** The ack callback if the client sent one (it's the last argument). */
export const ackOf = <T>(ack: unknown): ((res: T) => void) | undefined =>
  typeof ack === "function" ? (ack as (res: T) => void) : undefined;

/** What kind of refusal it was, where the client can act on it (like `errors` over REST) */
export const errorCode = (error: unknown): string | undefined =>
  error instanceof ApiError ? error.errors[0] : undefined;

export const UNEXPECTED_ERROR = "Something went wrong";

/**
 * What to tell the client about a failed event. Only ApiError messages are
 * written for people; anything else (a database error, say) is logged here and
 * reaches them as a plain "Something went wrong" (S30).
 */
export const clientError = (event: string, error: unknown): string => {
  if (error instanceof ApiError) {
    logger.debug({ event, error }, "socket event refused");
    return error.message;
  }
  logger.error({ event, err: error }, "socket event failed");
  return UNEXPECTED_ERROR;
};
