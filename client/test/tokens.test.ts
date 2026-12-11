/**
 * Contrast checks over the colour tokens in app/globals.css, for both themes.
 * Reads the CSS itself, so a token change that breaks contrast fails here.
 *
 * Text: 4.5:1 (WCAG AA). Large or non-text UI (focus ring, unread dot): 3:1.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// jsdom gives import.meta.url an http scheme, so resolve from the project root
const css = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`No ${selector} block in globals.css`);
  const body = css.slice(start, css.indexOf("}", start));
  const vars: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) vars[name] = value.trim();
  return vars;
}

type RGBA = [number, number, number, number];

function parse(color: string): RGBA {
  const hex = color.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const rgb = color.match(/^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([\d.]+))?\s*\)$/);
  if (rgb) return [+rgb[1], +rgb[2], +rgb[3], rgb[4] ? +rgb[4] : 1];
  throw new Error(`Can't parse colour ${color}`);
}

/** A translucent colour laid over an opaque one. */
function over([r, g, b, a]: RGBA, [br, bg, bb]: RGBA): RGBA {
  return [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a), 1];
}

function luminance([r, g, b]: RGBA): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(fg: string, bg: string): number {
  const back = parse(bg);
  const a = luminance(over(parse(fg), back));
  const b = luminance(back);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const themes = { light: block(":root"), dark: block(".dark") };

// [text token, surface token, minimum ratio]
const PAIRS: [string, string, number][] = [
  // Three text roles on every surface they're used on
  ...["background", "sidebar", "card", "popover", "raised"].flatMap(
    (surface): [string, string, number][] => [
      ["foreground", surface, 4.5],
      ["subtle", surface, 4.5],
      ["muted-foreground", surface, 4.5],
    ],
  ),
  ["foreground", "bubble-in", 4.5],
  // Timestamps and the typing line sit straight on the doodle backdrop
  ["muted-foreground", "doodle-surface", 4.5],
  ["muted-foreground", "raised-strong", 3],
  // The accent: own bubbles, primary buttons, unread counts
  ["primary-foreground", "primary", 4.5],
  ["primary-foreground", "primary-hover", 4.5],
  // Accent used as ink: the seen mark, unread times
  ["accent-ink", "background", 4.5],
  ["accent-ink", "sidebar", 4.5],
  // Non-text UI
  ["ring", "background", 3],
  ["destructive", "card", 4.5],
  ["positive", "sidebar", 3],
];

describe.each(Object.entries(themes))("%s theme tokens", (_, vars) => {
  it.each(PAIRS)("%s on %s reaches %s:1", (fg, bg, min) => {
    expect(vars[fg], `--${fg}`).toBeDefined();
    expect(vars[bg], `--${bg}`).toBeDefined();
    expect(contrast(vars[fg], vars[bg])).toBeGreaterThanOrEqual(min);
  });
});

describe.each(Object.entries(themes))("%s theme doodle pill", (_, vars) => {
  it("white pill text reaches 4.5:1 over the doodle backdrop", () => {
    // The pill is translucent, so measure it as laid over the backdrop
    const [r, g, b] = over(parse(vars["doodle-pill"]), parse(vars["doodle-surface"]));
    const pill = `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;
    expect(contrast("#ffffff", pill)).toBeGreaterThanOrEqual(4.5);
  });
});
