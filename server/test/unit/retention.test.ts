import { describe, expect, it } from "vitest";
import { DAY_S, expiryFor, hasExpired, isTimerChoice, timerLabel } from "../../utils/timer.ts";
import { retryDelayMs } from "../../services/photoDeletion.service.ts";
import { viewStart } from "../../utils/serializers.ts";

describe("disappearing-message timers", () => {
  it("offers off, 24 hours, 7 days and 90 days, and nothing else outside tests", () => {
    expect([0, DAY_S, 7 * DAY_S, 90 * DAY_S].every(isTimerChoice)).toBe(true);
    expect([1, 10, 3600, 2 * DAY_S, -DAY_S].some(isTimerChoice)).toBe(false);
  });

  it("gives a message its expiry only under a timer", () => {
    const sent = new Date("2026-12-22T10:00:00Z");
    expect(expiryFor(0, sent)).toBeUndefined();
    expect(expiryFor(undefined, sent)).toBeUndefined();
    expect(expiryFor(DAY_S, sent)?.toISOString()).toBe("2026-12-23T10:00:00.000Z");
  });

  it("counts a message as gone from the moment it expires", () => {
    const now = Date.parse("2026-12-22T10:00:00Z");
    expect(hasExpired(new Date(now), now)).toBe(true);
    expect(hasExpired(new Date(now + 1), now)).toBe(false);
    expect(hasExpired(undefined, now)).toBe(false);
  });

  it("names each choice", () => {
    expect([DAY_S, 7 * DAY_S, 90 * DAY_S, 10].map(timerLabel)).toEqual([
      "24 hours",
      "7 days",
      "90 days",
      "10 seconds",
    ]);
  });
});

describe("where someone's history starts", () => {
  const joined = new Date("2026-12-01");
  const cleared = new Date("2026-12-10");
  it("is the later of joining and clearing", () => {
    expect(viewStart({ historyFrom: joined, clearedAt: cleared })).toBe(cleared);
    expect(viewStart({ historyFrom: cleared, clearedAt: joined })).toBe(cleared);
    expect(viewStart({ historyFrom: joined })).toBe(joined);
    expect(viewStart({ clearedAt: cleared })).toBe(cleared);
    expect(viewStart({})).toBeNull();
  });
});

describe("photo deletion retries", () => {
  it("back off from a minute and stop growing at six hours", () => {
    expect(retryDelayMs(1)).toBe(60_000);
    expect(retryDelayMs(2)).toBe(120_000);
    expect(retryDelayMs(5)).toBe(16 * 60_000);
    expect(retryDelayMs(30)).toBe(6 * 60 * 60_000);
  });
});
