import { describe, it, expect } from "vitest";
import { parseDurationSeconds } from "../../utils/duration.ts";

describe("parseDurationSeconds", () => {
  it.each([
    ["15m", 900],
    ["7d", 604800],
    ["1h", 3600],
    ["30s", 30],
    ["2w", 1209600],
    ["900", 900],
  ])("%s -> %i", (input, seconds) => {
    expect(parseDurationSeconds(input)).toBe(seconds);
  });

  it("rejects nonsense", () => {
    expect(() => parseDurationSeconds("soon")).toThrow();
    expect(() => parseDurationSeconds("5y")).toThrow();
  });
});
