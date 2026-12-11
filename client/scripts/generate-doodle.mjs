#!/usr/bin/env node
/**
 * Builds public/doodle.svg: one seamless tile of hand-drawn line glyphs, packed densely
 * the way messenger wallpapers are. The tile is used as a CSS mask (see .bg-doodle in
 * app/globals.css), so only the strokes matter: their colour comes from the gradient behind.
 *
 * Deterministic: the same SEED gives the same file. Run with `npm run doodle`.
 */
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SEED = 20261211;
const TILE = 680; // px, drawn 1:1 by the CSS mask
const STROKE = 1.05; // px, kept constant whatever a glyph's scale (non-scaling-stroke)
const GAP = 4; // px between neighbouring glyphs

// ─── Glyphs, each drawn in a 48×48 box centred on (24, 24) ───────────────────

const range = (n) => Array.from({ length: n }, (_, i) => i);
const polar = (cx, cy, r, deg) => {
  const a = (deg * Math.PI) / 180;
  return [+(cx + r * Math.cos(a)).toFixed(2), +(cy + r * Math.sin(a)).toFixed(2)];
};
const p = (d) => `<path d="${d}"/>`;
const c = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;
const e = (cx, cy, rx, ry) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/>`;

const sunRays = range(8)
  .map((i) => {
    const [x1, y1] = polar(24, 24, 11, i * 45);
    const [x2, y2] = polar(24, 24, 17, i * 45);
    return `M${x1} ${y1}L${x2} ${y2}`;
  })
  .join("");
const lemonSegments = range(6)
  .map((i) => {
    const [x, y] = polar(24, 24, 10, i * 60 + 15);
    return `M24 24L${x} ${y}`;
  })
  .join("");
const petals = range(5)
  .map((i) => {
    const [x, y] = polar(24, 20, 7, i * 72 - 90);
    return c(x, y, 4.6);
  })
  .join("");
const spiral = (() => {
  let d = "M24 24";
  for (let t = 0.4; t < 6 * Math.PI; t += 0.35) {
    const r = 1.1 * t;
    d += `L${(24 + r * Math.cos(t)).toFixed(2)} ${(24 + r * Math.sin(t)).toFixed(2)}`;
  }
  return d;
})();

/** [name, markup, bounding radius in glyph units] */
const GLYPHS = [
  ["cup", p("M12 18h20v12a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8zM32 21a5 5 0 0 1 0 10M18 13q-2-3 0-6q2-3 0-6M25 13q-2-3 0-6q2-3 0-6M8 41h28"), 22],
  ["teapot", p("M13 24q11-11 22 0v7q0 9-11 9t-11-9zM19 16h10M24 16v-4M13 26q-7 0-8-7M35 24q7-1 7 6q0 5-7 5"), 22],
  ["envelope", p("M7 13h34v22H7zM7 13l17 13l17-13M7 35l12-11M41 35L29 24"), 22],
  ["plane", p("M5 25L43 8L33 40L22 29zM22 29L43 8M22 29l-1 10l6-6"), 23],
  ["pencil", p("M9 39l3-9L33 9l6 6l-21 21zM12 30l6 6M29 13l6 6M9 39l4-1"), 22],
  ["note", p("M12 7h18l8 8v26H12zM30 7v8h8M17 21h16M17 27h16M17 33h10"), 21],
  ["lamp", p("M13 41h20M23 41v-5M23 36l-7-14l9-9M27 11l11 5l-4 8l-11-5zM36 25q1 3-1 5"), 21],
  ["bubble", p("M7 11h34v21H22l-9 8v-8H7zM13 19h22M13 25h14"), 22],
  ["heart", p("M24 39C10 29 7 20 11 14c4-6 11-4 13 2c2-6 9-8 13-2c4 6 1 15-13 25z"), 18],
  ["star", p("M24 6l5 11l12 1l-9 8l3 12l-11-6l-11 6l3-12l-9-8l12-1z"), 19],
  ["cloud", p("M13 35h23a7 7 0 0 0 0-14a10 10 0 0 0-19-2a8 8 0 0 0-4 16z"), 20],
  ["sun", c(24, 24, 7) + p(sunRays), 18],
  ["moon", p("M30 7a17 17 0 1 0 11 27a13 13 0 0 1-11-27z") + p("M38 12l1 3l3 1l-3 1l-1 3l-1-3l-3-1l3-1z"), 20],
  ["leaf", p("M9 39Q9 9 39 9Q39 39 9 39zM9 39L31 17M18 30h7M23 25v-6"), 21],
  ["flower", petals + c(24, 20, 3) + p("M24 30v14M24 38q-6-1-8-6q6 0 8 6"), 21],
  ["plant", p("M15 30h18l-2 12H17zM13 30h22M24 30V19M24 23q-9 0-10-9q9 0 10 9M24 20q9-1 10-10q-9 0-10 10"), 21],
  ["apple", p("M24 16c-6-4-14-1-14 9c0 9 6 15 10 15c2 0 3-1 4-1s2 1 4 1c4 0 10-6 10-15c0-10-8-13-14-9zM24 16q0-6 4-8M26 12q6-3 9 1q-6 3-9-1z"), 19],
  ["lemon", c(24, 24, 14) + c(24, 24, 11) + p(lemonSegments), 15],
  ["cherries", c(15, 35, 5) + c(31, 33, 5) + p("M15 30q2-14 14-21M31 28q-2-11 -2-19M29 9q5-3 9 1q-5 3-9-1z"), 19],
  ["donut", c(24, 24, 15) + c(24, 24, 5) + p("M15 17l2 2M30 14l-1 3M33 26l3 1M18 31l-2 2M26 33l1 3M13 24h3"), 16],
  ["cupcake", p("M14 27h20l-3 14H17zM19 27l1 14M24 27v14M29 27l-1 14M12 27q0-12 12-12t12 12") + c(24, 12, 2.5), 21],
  ["icecream", p("M16 23l8 20l8-20M15 23a9 9 0 0 1 18 0zM18 29l11-4M20 35l7-3M21 15q3-5 7-2"), 21],
  ["key", c(13, 24, 7) + c(13, 24, 2.5) + p("M20 24h22M36 24v6M41 24v5"), 21],
  ["scissors", c(14, 35, 5) + c(34, 35, 5) + p("M17 31L35 7M31 31L13 7M24 20h0.1"), 22],
  ["clip", p("M19 11v23a6 6 0 0 0 12 0V10a4 4 0 0 0-8 0v23"), 17],
  ["book", p("M24 14q-8-5-18-3v27q10-2 18 3q8-5 18-3V11q-10-2-18 3zM24 14v27M10 18q5-1 10 1M10 24q5-1 10 1M28 19q5-2 10-1M28 25q5-2 10-1"), 22],
  ["camera", p("M7 16h8l3-5h12l3 5h8v22H7z") + c(24, 27, 7) + c(24, 27, 3) + c(36, 20, 1), 22],
  ["clock", c(24, 24, 16) + p("M24 13v11l7 5M24 9v2M24 37v2M9 24h2M37 24h2"), 17],
  ["balloon", e(24, 18, 10, 12) + p("M22 30l2 3l2-3M24 33q-4 5 0 9q3 3 0 6M19 13q1-4 5-5"), 23],
  ["umbrella", p("M6 24a18 15 0 0 1 36 0q-4-4-9 0q-4-4-9 0q-5-4-9 0q-5-4-9 0zM24 9v-2M24 24v14a3 3 0 0 1-6 0"), 22],
  ["note-music", e(14, 36, 5, 4) + e(32, 32, 5, 4) + p("M19 36V12l18-5v25M19 18l18-5"), 21],
  ["house", p("M7 23L24 8l17 15M11 20v21h26V20M20 41V30h8v11M30 14V8h5v10"), 22],
  ["fish", p("M7 24q15-15 29 0q-14 15-29 0zM36 24l7-7v14zM21 17q3 7 0 14") + c(14, 22, 1.4), 21],
  ["bird", p("M8 30q11 1 15-10q4-8 12-6l6 3l-6 2q2 12-10 16q-9 3-17-5zM17 29q6 0 9-5M25 36l-2 6M29 36l1 6") + c(33, 18, 1), 22],
  ["cat", p("M12 19l1-11l8 7h6l8-7l1 11q4 6 2 12q-4 9-14 9t-14-9q-2-6 2-12zM22 28l2 2l2-2M5 27l9 1M5 32l9-1M43 27l-9 1M43 32l-9-1") + c(18, 23, 1.5) + c(30, 23, 1.5), 22],
  ["glasses", c(14, 26, 8) + c(34, 26, 8) + p("M22 25q2-2 4 0M6 24L3 19M42 24l3-5"), 22],
  ["bulb", p("M18 31q-7-5-7-12a13 13 0 0 1 26 0q0 7-7 12v4H18zM19 39h10M21 43h6M21 31l-2-11l5 4l5-4l-2 11"), 21],
  ["gift", p("M9 19h30v7H9zM11 26h26v16H11zM24 19v23M24 19q-9-11-11-4q0 4 11 4q9-11 11-4q0 4-11 4"), 22],
  ["ticks", p("M7 27l6 6l13-15M18 31l2 2l13-15M33 33h8"), 18],
  ["rocket", p("M24 5q11 9 8 25H16q-3-16 8-25zM16 30l-6 8l7-1M32 30l6 8l-7-1M20 36q4 8 8 0") + c(24, 18, 4), 22],
  ["mug-pencils", p("M14 22h20l-2 20H16zM18 22l-4-14l3-1l4 15M26 22l2-15h3l-2 15M30 22l5-11l2 1l-4 10"), 21],
  ["swoosh", p("M8 30q16-6 32-20M14 33q8 3 18-6M40 10l-3 9l-6-2z"), 19],
];

/** Small fillers that go into the gaps afterwards. */
const FILLERS = [
  ["dot", c(24, 24, 1.8), 3],
  ["ring", c(24, 24, 4), 5],
  ["plus", p("M24 18v12M18 24h12"), 7],
  ["spark", p("M24 15v18M15 24h18M18 18l12 12M30 18L18 30"), 9],
  ["spiral", p(spiral), 21],
  ["wave", p("M6 24q4-7 9 0t9 0t9 0t9 0"), 19],
  ["mini-heart", p("M24 33C16 27 14 22 17 19c2-3 6-2 7 1c1-3 5-4 7-1c3 3 1 8-7 14z"), 10],
  ["mini-star", p("M24 15l2.6 6l6.4.6l-5 4.4l1.6 6.4L24 29l-5.6 3.4l1.6-6.4l-5-4.4l6.4-.6z"), 10],
];

// ─── Placement: seeded dart throwing on a torus, so the tile wraps seamlessly ───

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const between = (lo, hi) => lo + rand() * (hi - lo);

function torusDistance(a, b) {
  let dx = Math.abs(a.x - b.x);
  let dy = Math.abs(a.y - b.y);
  if (dx > TILE / 2) dx = TILE - dx;
  if (dy > TILE / 2) dy = TILE - dy;
  return Math.hypot(dx, dy);
}

const placed = [];

function scatter(pool, { scaleMin, scaleMax, attempts, gap, avoidRepeatWithin }) {
  let cursor = Math.floor(rand() * pool.length);
  for (let i = 0; i < attempts; i++) {
    const [name, , radius] = pool[cursor % pool.length];
    const scale = between(scaleMin, scaleMax);
    const r = radius * scale;
    const candidate = { x: rand() * TILE, y: rand() * TILE, r };
    const fits = placed.every((other) => {
      const d = torusDistance(candidate, other);
      if (d < candidate.r + other.r + gap) return false;
      // The same glyph twice side by side reads as a stamp, not a drawing
      return !(avoidRepeatWithin && other.name === name && d < avoidRepeatWithin);
    });
    if (!fits) continue;
    placed.push({ ...candidate, name, scale, rotate: between(-40, 40) });
    cursor += 1 + Math.floor(rand() * 3);
  }
}

scatter(GLYPHS, { scaleMin: 1.05, scaleMax: 1.5, attempts: 12000, gap: GAP, avoidRepeatWithin: 260 });
scatter(GLYPHS, { scaleMin: 0.68, scaleMax: 0.95, attempts: 8000, gap: GAP, avoidRepeatWithin: 180 });
scatter(FILLERS, { scaleMin: 0.7, scaleMax: 1.05, attempts: 12000, gap: 3 });

// ─── Write the SVG ───────────────────────────────────────────────────────────

const all = [...GLYPHS, ...FILLERS];
const used = new Set(placed.map((item) => item.name));
const defs = all
  .filter(([name]) => used.has(name))
  .map(([name, markup]) => `<g id="${name}">${markup}</g>`)
  .join("\n");

const uses = [];
for (const item of placed) {
  // Draw a copy on each side the glyph crosses, so neighbouring tiles join up
  for (const dx of [-TILE, 0, TILE]) {
    for (const dy of [-TILE, 0, TILE]) {
      const x = item.x + dx;
      const y = item.y + dy;
      if (x + item.r < 0 || x - item.r > TILE || y + item.r < 0 || y - item.r > TILE) continue;
      const transform = `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${item.rotate.toFixed(1)}) scale(${item.scale.toFixed(3)}) translate(-24 -24)`;
      uses.push(`<use href="#${item.name}" transform="${transform}"/>`);
    }
  }
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" viewBox="0 0 ${TILE} ${TILE}">
<!-- Generated by scripts/generate-doodle.mjs (seed ${SEED}). Used as a CSS mask: only the strokes matter. -->
<style>path,circle,ellipse{fill:none;stroke:#000;stroke-width:${STROKE};stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}</style>
<defs>
${defs}
</defs>
${uses.join("\n")}
</svg>
`;

const out = resolve(dirname(fileURLToPath(import.meta.url)), "../public/doodle.svg");
writeFileSync(out, svg);
console.log(`doodle.svg: ${placed.length} glyphs, ${uses.length} uses, ${(svg.length / 1024).toFixed(1)} kB`);
