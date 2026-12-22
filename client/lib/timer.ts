/*
 * Disappearing messages: a chat's timer is how long each new message lives, in
 * seconds; 0 is off. The server accepts these values only (server/utils/timer.ts).
 */

const DAY = 24 * 60 * 60;

export const TIMER_CHOICES: { seconds: number; label: string }[] = [
  { seconds: 0, label: "Off" },
  { seconds: DAY, label: "24 hours" },
  { seconds: 7 * DAY, label: "7 days" },
  { seconds: 90 * DAY, label: "90 days" },
];

/** "24 hours", "7 days", "90 days"; a test timer reads in seconds */
export function timerLabel(seconds: number): string {
  if (seconds <= 0) return "Off";
  if (seconds % DAY === 0)
    return seconds === DAY ? "24 hours" : `${seconds / DAY} days`;
  return `${seconds} seconds`;
}

/** Short form for the chat header: "24h", "7d", "90d" */
export function timerShort(seconds: number): string {
  if (seconds % DAY === 0) return seconds === DAY ? "24h" : `${seconds / DAY}d`;
  return `${seconds}s`;
}
