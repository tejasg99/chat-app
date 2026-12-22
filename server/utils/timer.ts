import { env } from "../config/env.ts";

/*
 * Disappearing messages (M14). A chat's timer is how long each new message lives,
 * in seconds; 0 is off. The choices are fixed so the UI can name each one.
 */

export const DAY_S = 24 * 60 * 60;

/** Off, 24 hours, 7 days, 90 days */
export const TIMER_CHOICES = [0, DAY_S, 7 * DAY_S, 90 * DAY_S] as const;

/** Only with SHORT_TIMERS=on outside production, so E2E needn't wait a day */
export const TEST_TIMER_S = 10;

export const isTimerChoice = (seconds: number): boolean =>
  (TIMER_CHOICES as readonly number[]).includes(seconds) ||
  (env.shortTimers && seconds === TEST_TIMER_S);

/** When a message sent at `sentAt` under a timer of `seconds` goes. Undefined when it stays. */
export const expiryFor = (seconds: number | undefined | null, sentAt: Date): Date | undefined =>
  seconds && seconds > 0 ? new Date(sentAt.getTime() + seconds * 1000) : undefined;

/** True once a message's time is up. Reads check this: Mongo's TTL job is about a minute late. */
export const hasExpired = (expiresAt: unknown, now = Date.now()): boolean =>
  !!expiresAt && new Date(expiresAt as Date).getTime() <= now;

/** A filter that leaves out expired messages (missing expiresAt matches too). */
export const notExpired = (now = new Date()) => ({ expiresAt: { $not: { $lte: now } } });

/** "24 hours", "7 days", "90 days" (and "10 seconds" in tests) */
export const timerLabel = (seconds: number): string => {
  if (seconds % DAY_S === 0) {
    const days = seconds / DAY_S;
    return days === 1 ? "24 hours" : `${days} days`;
  }
  return `${seconds} seconds`;
};
