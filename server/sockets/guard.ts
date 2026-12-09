import type { Socket } from "socket.io";
import {
  parseSocketPayload,
  type SocketEvent,
  type SocketPayload,
} from "../validations/socket.validation.ts";
import { allowSocketEvent, type LimitedEvent } from "../services/socketRateLimit.service.ts";
import { logger } from "../utils/logger.ts";
import type {
  ClientToServerEvents,
  InterServerEvents,
  ServerToClientEvents,
  SocketData,
} from "../types/index.ts";

type SocketType = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

export const RATE_LIMITED = "You're doing that too fast. Wait a moment and try again.";

export type GuardResult<E extends SocketEvent> =
  | { ok: true; data: SocketPayload<E> }
  | { ok: false; error: string };

/**
 * Every client event goes through here first: the rate limit is checked,
 * then the payload is validated against its schema. Only clean, typed data
 * reaches handler logic. Rejections are logged at debug level so a flood
 * doesn't flood the logs too.
 */
export const guardEvent = async <E extends SocketEvent & LimitedEvent>(
  socket: SocketType,
  event: E,
  payload: unknown,
): Promise<GuardResult<E>> => {
  if (!(await allowSocketEvent(event, socket.data.userId))) {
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
