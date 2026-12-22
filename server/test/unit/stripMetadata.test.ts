import { describe, expect, it } from "vitest";
import { BadImageError, stripMetadata } from "../../utils/stripMetadata.ts";
import { makeGif, makePng, pngChunk } from "../helpers/images.ts";

// S18: what a photo says beyond its pixels is removed before it is stored.

const SECRET = "GPS 51.5007N 0.1246W";
const has = (buf: Buffer, text: string) => buf.includes(Buffer.from(text, "latin1"));

// ─── JPEG ─────────────────────────────────────────────────────────────────────

const segment = (marker: number, data: Buffer | string): Buffer => {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data, "latin1");
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};

/** Exif as a phone writes it: orientation, a pointer to GPS data, and the GPS data. */
const exif = (orientation: number, order: "II" | "MM"): Buffer => {
  const le = order === "II";
  const b = Buffer.alloc(8 + 2 + 24 + 4);
  const u16 = (v: number, at: number) => (le ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at));
  const u32 = (v: number, at: number) => (le ? b.writeUInt32LE(v, at) : b.writeUInt32BE(v, at));
  b.write(order, 0, "latin1");
  u16(42, 2);
  u32(8, 4);
  u16(2, 8);
  u16(0x8825, 10); // GPS info
  u16(4, 12);
  u32(1, 14);
  u32(38, 18);
  u16(0x0112, 22); // orientation
  u16(3, 24);
  u32(1, 26);
  u16(orientation, 30);
  return Buffer.concat([Buffer.from("Exif\0\0", "latin1"), b, Buffer.from(SECRET, "latin1")]);
};

const JFIF = segment(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1"));
const TABLES = segment(0xdb, Buffer.alloc(65, 1));
// Pixels with an escaped 0xFF and a restart marker, which don't end them
const SCAN = Buffer.concat([
  segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
  Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]),
]);
const jpeg = (...segments: Buffer[]): Buffer =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments, SCAN, Buffer.from([0xff, 0xd9])]);

describe("JPEG", () => {
  it("removes location, camera data, XMP, IPTC and comments, and keeps the picture", () => {
    const icc = segment(0xe2, "ICC_PROFILE\0\x01\x01profile");
    const dirty = jpeg(
      JFIF,
      segment(0xe1, exif(1, "MM")),
      segment(0xe1, `http://ns.adobe.com/xap/1.0/\0<x>${SECRET}</x>`),
      icc,
      segment(0xed, `Photoshop 3.0\0${SECRET}`),
      segment(0xfe, SECRET),
      TABLES,
    );
    const clean = stripMetadata(dirty);
    expect(clean.equals(jpeg(JFIF, icc, TABLES))).toBe(true);
    expect(has(clean, SECRET)).toBe(false);
  });

  it.each(["II", "MM"] as const)("keeps only which way up it goes (%s)", (order) => {
    const clean = stripMetadata(jpeg(JFIF, segment(0xe1, exif(6, order)), TABLES));
    expect(has(clean, "GPS")).toBe(false);
    const at = clean.indexOf(Buffer.from("Exif\0\0", "latin1")) + 6;
    expect(clean.readUInt16BE(at + 8)).toBe(1); // one tag
    expect(clean.readUInt16BE(at + 10)).toBe(0x0112);
    expect(clean.readUInt16BE(at + 18)).toBe(6);
    // Cleaning a clean file changes nothing
    expect(stripMetadata(clean).equals(clean)).toBe(true);
  });

  it("drops anything after the end, like the video in a motion photo", () => {
    const clean = stripMetadata(Buffer.concat([jpeg(TABLES), Buffer.from(SECRET)]));
    expect(clean.equals(jpeg(TABLES))).toBe(true);
  });

  it("drops a JFIF thumbnail, which can show what was cropped away", () => {
    const withThumb = segment(
      0xe0,
      Buffer.concat([
        Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\x01\x01", "latin1"),
        Buffer.from("RGB"),
      ]),
    );
    expect(stripMetadata(jpeg(withThumb, TABLES)).equals(jpeg(JFIF, TABLES))).toBe(true);
  });

  it("survives Exif it can't read", () => {
    const junk = segment(
      0xe1,
      Buffer.concat([Buffer.from("Exif\0\0II*\0"), Buffer.alloc(12, 0xee)]),
    );
    expect(stripMetadata(jpeg(junk, TABLES)).equals(jpeg(TABLES))).toBe(true);
  });
});

// ─── PNG ──────────────────────────────────────────────────────────────────────

describe("PNG", () => {
  it("removes text, Exif, time and unknown chunks, and anything after the end", () => {
    const keep = pngChunk("gAMA", Buffer.from([0, 0, 0xb1, 0x8f]));
    const dirty = Buffer.concat([
      makePng(3, 2, [
        pngChunk("tEXt", Buffer.from(`Comment\0${SECRET}`)),
        pngChunk("iTXt", Buffer.from(SECRET)),
        pngChunk("eXIf", Buffer.from(SECRET)),
        pngChunk("tIME", Buffer.alloc(7)),
        pngChunk("caBX", Buffer.from(SECRET)),
        keep,
      ]),
      Buffer.from(SECRET),
    ]);
    expect(stripMetadata(dirty).equals(makePng(3, 2, [keep]))).toBe(true);
  });
});

// ─── WebP ─────────────────────────────────────────────────────────────────────

const chunk = (type: string, data: Buffer): Buffer => {
  const head = Buffer.alloc(8);
  head.write(type, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
};
const webp = (...chunks: Buffer[]): Buffer => {
  const body = Buffer.concat([Buffer.from("WEBP"), ...chunks]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};
const vp8x = (flags: number) => chunk("VP8X", Buffer.from([flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]));

describe("WebP", () => {
  it("removes Exif, XMP and unknown chunks, their flags, and trailing data", () => {
    const pixels = chunk("VP8 ", Buffer.from([1, 2, 3]));
    const dirty = Buffer.concat([
      webp(
        vp8x(0x10 | 0x08 | 0x04),
        pixels,
        chunk("EXIF", Buffer.from(SECRET)),
        chunk("XMP ", Buffer.from(SECRET)),
        chunk("JUNK", Buffer.from(SECRET)),
      ),
      Buffer.from(SECRET),
    ]);
    expect(stripMetadata(dirty).equals(webp(vp8x(0x10), pixels))).toBe(true);
  });
});

// ─── GIF ──────────────────────────────────────────────────────────────────────

describe("GIF", () => {
  const extension = (label: number, ...blocks: Buffer[]) =>
    Buffer.concat([
      Buffer.from([0x21, label]),
      ...blocks.map((b) => Buffer.concat([Buffer.from([b.length]), b])),
      Buffer.from([0]),
    ]);

  it("removes comments and other programs' data, and keeps timing and looping", () => {
    const timing = extension(0xf9, Buffer.from([0, 10, 0, 0]));
    const loop = extension(0xff, Buffer.from("NETSCAPE2.0"), Buffer.from([1, 0, 0]));
    const dirty = Buffer.concat([
      makeGif([
        extension(0xfe, Buffer.from(SECRET)),
        extension(0xff, Buffer.from("XMP DataXMP"), Buffer.from(SECRET)),
        loop,
        timing,
      ]),
      Buffer.from(SECRET),
    ]);
    expect(stripMetadata(dirty).equals(makeGif([loop, timing]))).toBe(true);
  });
});

// ─── Files that don't hold together ───────────────────────────────────────────

describe("damaged files", () => {
  const whole = {
    jpeg: jpeg(JFIF, segment(0xe1, exif(6, "II")), TABLES),
    png: makePng(3, 2, [pngChunk("tEXt", Buffer.from(SECRET))]),
    gif: makeGif(),
    webp: webp(vp8x(0), chunk("VP8 ", Buffer.from([1, 2, 3, 4]))),
  };

  it.each(Object.entries(whole))("refuses a %s cut off anywhere", (_kind, file) => {
    expect(() => stripMetadata(file)).not.toThrow();
    for (let length = 0; length < file.length; length++) {
      expect(() => stripMetadata(file.subarray(0, length)), `cut at ${length}`).toThrow(
        BadImageError,
      );
    }
  });

  it.each(Object.entries(whole))("never fails in any other way on a corrupted %s", (_k, file) => {
    for (let at = 0; at < file.length; at++) {
      for (const value of [0x00, 0x7f, 0xff]) {
        const broken = Buffer.from(file);
        broken[at] = value;
        try {
          stripMetadata(broken);
        } catch (err) {
          expect(err, `byte ${at} = ${value}`).toBeInstanceOf(BadImageError);
        }
      }
    }
  });
});
