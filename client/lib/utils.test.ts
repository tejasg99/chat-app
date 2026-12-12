import { describe, expect, it } from "vitest";
import { cn } from "./utils";
import { bubble } from "@/components/chat/bubble";

describe("cn", () => {
  it("treats the custom text-body size as a size, not a colour", () => {
    // Regression: own bubbles lost text-primary-foreground and showed dark text in light mode
    expect(cn("text-primary-foreground text-body")).toBe("text-primary-foreground text-body");
    expect(cn(bubble({ tone: "own", kind: "text", own: true }))).toContain("text-primary-foreground");
  });

  it("still lets a later size or colour win", () => {
    expect(cn("text-body", "text-sm")).toBe("text-sm");
    expect(cn("text-foreground", "text-primary-foreground")).toBe("text-primary-foreground");
  });
});
