import {
  differenceInCalendarDays,
  format,
  isSameDay,
  isSameYear,
} from "date-fns";

/**
 * Label for a day separator in a conversation: "Today", "Yesterday", a
 * weekday within the last week, else the date (with the year if it isn't
 * this year).
 */
export function dayLabel(date: Date, now: Date = new Date()): string {
  const days = differenceInCalendarDays(now, date);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return format(date, "EEEE");
  return isSameYear(date, now)
    ? format(date, "MMMM d")
    : format(date, "MMMM d, yyyy");
}

/** True when two ISO times fall on different calendar days (local time). */
export function isNewDay(
  current: string,
  previous: string | undefined,
): boolean {
  if (!previous) return true;
  return !isSameDay(new Date(current), new Date(previous));
}

/**
 * Compact age for the chat list: "now", "5m", "3h", "2d", then the date
 * ("Dec 3", or "Dec 3, 2025" in another year).
 */
export function shortAge(date: Date, now: Date = new Date()): string {
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = differenceInCalendarDays(now, date);
  if (days < 7) return `${Math.max(1, days)}d`;
  return isSameYear(date, now) ? format(date, "MMM d") : format(date, "MMM d, yyyy");
}
