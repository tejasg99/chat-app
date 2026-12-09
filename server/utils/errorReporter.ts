import { logger } from "./logger.ts";

/*
 * Error tracking hook. Unexpected errors (500s, socket handler crashes,
 * unhandled rejections) are passed here. By default they're only logged;
 * to send them to Sentry or similar, register a reporter at startup:
 *
 *   import * as Sentry from "@sentry/node";
 *   Sentry.init({ dsn: process.env.SENTRY_DSN });
 *   setErrorReporter((err, ctx) => Sentry.captureException(err, { extra: ctx }));
 *
 * Kept as a hook so the server has no hard dependency on any vendor.
 */

export type ErrorContext = Record<string, unknown>;
export type ErrorReporter = (error: unknown, context: ErrorContext) => void;

let reporter: ErrorReporter | null = null;

export const setErrorReporter = (fn: ErrorReporter | null): void => {
  reporter = fn;
};

export const reportError = (error: unknown, context: ErrorContext = {}): void => {
  if (!reporter) return;
  try {
    reporter(error, context);
  } catch (err) {
    // A broken reporter must never take the request down with it
    logger.warn({ err }, "Error reporter threw");
  }
};
