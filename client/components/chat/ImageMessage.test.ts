import { describe, it, expect } from "vitest";
import { fitImage } from "./ImageMessage";

describe("fitImage", () => {
  it("keeps small images at their own size", () => {
    expect(fitImage(100, 50)).toEqual({ width: 100, height: 50 });
  });

  it("scales wide and tall images to fit, keeping the aspect ratio", () => {
    expect(fitImage(2800, 1400)).toEqual({ width: 280, height: 140 });
    expect(fitImage(1000, 4000)).toEqual({ width: 72, height: 288 });
  });
});
